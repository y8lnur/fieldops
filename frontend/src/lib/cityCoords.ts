/**
 * Координаты основных городов Казахстана + ближнего зарубежья.
 * Используются для отображения городов на карте /app/map.
 *
 * Petropavl и Petropavlovsk — один город (дубликат из разных источников),
 * указываем одни координаты.
 */
export const CITY_COORDS: Record<string, [number, number]> = {
  // Kazakhstan
  Almaty: [43.238, 76.945],
  Astana: [51.169, 71.449],
  Shymkent: [42.315, 69.586],
  Aktobe: [50.283, 57.167],
  Oskemen: [49.948, 82.628],          // Усть-Каменогорск
  Karaganda: [49.807, 73.087],
  Kyzylorda: [44.852, 65.508],
  Taraz: [42.901, 71.367],
  Atyrau: [47.094, 51.924],
  Aktau: [43.640, 51.198],
  Oral: [51.230, 51.366],              // Уральск
  Kostanay: [53.214, 63.633],
  Pavlodar: [52.288, 76.967],
  Turkistan: [43.297, 68.252],
  Semey: [50.411, 80.227],
  Kokshetau: [53.284, 69.396],
  Taldykorgan: [45.017, 78.374],
  Petropavl: [54.876, 69.150],
  Petropavlovsk: [54.876, 69.150],     // дубль
  Jezkazgan: [47.789, 67.711],
  Zhanaozen: [43.341, 52.857],
  Ekibastuz: [51.724, 75.323],
  Temirtau: [50.054, 72.964],
  Balkhash: [46.844, 74.987],
  Usharal: [46.165, 80.940],

  // KGZ
  Bishkek: [42.874, 74.586],
  Osh: [40.514, 72.802],
};

export function getCityCoord(name: string): [number, number] | null {
  return CITY_COORDS[name] ?? null;
}
