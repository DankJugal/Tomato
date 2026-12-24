export type Point = { lat: number; lng: number };

export function distanceM(a: Point, b: Point): number {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLng = (b.lng - a.lng) * rad;
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.sqrt(h));
}

// straight line x 1.3 for roads, at about 22 km/h
export const travelSeconds = (a: Point, b: Point) => (distanceM(a, b) * 1.3) / 6;
