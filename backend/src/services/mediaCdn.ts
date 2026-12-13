import { getSignedUrl } from '@aws-sdk/cloudfront-signer';

/** Called after the normal upload ownership / membership check. */
export function privateMediaUrl(filename: string, env: NodeJS.ProcessEnv = process.env, now = Date.now()) {
    const domain = env.MEDIA_CLOUDFRONT_DOMAIN;
    if (!domain) return null;
    const keyPairId = env.MEDIA_CLOUDFRONT_KEY_ID;
    const privateKey = env.MEDIA_CLOUDFRONT_PRIVATE_KEY;
    if (!/^[a-z0-9-]+\.cloudfront\.net$/i.test(domain) || !keyPairId || !privateKey) {
        throw new Error('Incomplete private CloudFront configuration');
    }
    if (!/^[a-zA-Z0-9_-]+\.[a-zA-Z0-9]+$/.test(filename)) return null;
    return getSignedUrl({
        url: 'https://' + domain + '/' + filename,
        keyPairId,
        privateKey: privateKey.replace(/\\n/g, '\n'),
        dateLessThan: new Date(now + 60000),
    });
}
