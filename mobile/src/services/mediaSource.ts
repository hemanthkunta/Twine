import api from './api';

// A message can contain an arbitrary URL. Only Twine upload paths may
// receive an access token. Rebuild the URL from our configured origin.
export function uploadUri(value: string) {
  const origin = api.getApiOrigin().replace(/\/$/, '');
  const path = value.startsWith(origin + '/') ? value.slice(origin.length) : value;
  if (!/^\/(?:uploads|api\/uploads|api\/media)\/[a-zA-Z0-9_-]+\.[a-zA-Z0-9]+$/.test(path)) return null;
  return origin + (path.startsWith('/uploads/') ? '/api' + path : path);
}

export function uploadReference(value: string) {
  const uri = uploadUri(value);
  if (!uri) throw Error('Invalid attachment URL');
  return '/uploads/' + uri.slice(uri.lastIndexOf('/') + 1);
}

export async function mediaSource(value: string) {
  const uri = uploadUri(value);
  if (!uri) throw Error('Unrecognized media address');
  const token = await api.ensureFreshToken();
  return {uri, headers:{Authorization:'Bearer ' + token}};
}
