export function locationPin(latitude:number, longitude:number) {
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude) ||
      Math.abs(latitude)>90 || Math.abs(longitude)>180) throw Error('Invalid coordinates');
  return '📍 ' + latitude.toFixed(5) + ', ' + longitude.toFixed(5);
}
