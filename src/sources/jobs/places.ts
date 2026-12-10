import { fold } from "./text.js";

export interface Place {
  name: string;
  county: string;
  lat: number;
  lon: number;
}

/** Default centre for distance filters: Dundrum, Dublin 14. */
export const DEFAULT_CENTRE = "Dundrum";

// name | county | lat | lon. County rows use the county town. Approximate town-centre coordinates.
const RAW = `
Carlow|Carlow|52.8365|-6.9341
Cavan|Cavan|53.9908|-7.3606
Ennis|Clare|52.8436|-8.9864
Shannon|Clare|52.7039|-8.8641
Cork|Cork|51.8985|-8.4756
Little Island|Cork|51.9086|-8.3539
Ballincollig|Cork|51.8879|-8.5892
Carrigaline|Cork|51.8117|-8.3986
Ringaskiddy|Cork|51.8304|-8.3219
Midleton|Cork|51.9143|-8.1727
Mallow|Cork|52.1347|-8.6451
Fermoy|Cork|52.1358|-8.2757
Bandon|Cork|51.7459|-8.7425
Cobh|Cork|51.8505|-8.2943
Macroom|Cork|51.9045|-8.9570
Clonakilty|Cork|51.6231|-8.8705
Skibbereen|Cork|51.5500|-9.2667
Youghal|Cork|51.9543|-7.8472
Mitchelstown|Cork|52.2658|-8.2681
Letterkenny|Donegal|54.9558|-7.7343
Donegal|Donegal|54.6549|-8.1041
Buncrana|Donegal|55.1333|-7.4500
Ballybofey|Donegal|54.7994|-7.7900
Dublin|Dublin|53.3498|-6.2603
Dundrum|Dublin|53.2927|-6.2460
Sandyford|Dublin|53.2743|-6.2251
Leopardstown|Dublin|53.2664|-6.2016
Stillorgan|Dublin|53.2889|-6.1997
Blackrock|Dublin|53.3015|-6.1778
Dun Laoghaire|Dublin|53.2944|-6.1339
Cherrywood|Dublin|53.2420|-6.1460
Tallaght|Dublin|53.2859|-6.3733
Citywest|Dublin|53.2880|-6.4420
Ballymount|Dublin|53.3110|-6.3480
Clondalkin|Dublin|53.3207|-6.3950
Park West|Dublin|53.3330|-6.3780
Lucan|Dublin|53.3572|-6.4486
Blanchardstown|Dublin|53.3885|-6.3756
Ballycoolin|Dublin|53.4080|-6.3560
Finglas|Dublin|53.3900|-6.3000
Santry|Dublin|53.3980|-6.2530
Swords|Dublin|53.4597|-6.2181
Malahide|Dublin|53.4508|-6.1544
Balbriggan|Dublin|53.6128|-6.1819
Dublin Airport|Dublin|53.4264|-6.2499
Ballsbridge|Dublin|53.3290|-6.2310
Rathmines|Dublin|53.3220|-6.2650
Rathfarnham|Dublin|53.2990|-6.2840
Baldoyle|Dublin|53.3990|-6.1260
Coolock|Dublin|53.3900|-6.2000
Clonskeagh|Dublin|53.3110|-6.2390
Galway|Galway|53.2707|-9.0568
Oranmore|Galway|53.2683|-8.9300
Ballinasloe|Galway|53.3275|-8.2194
Tuam|Galway|53.5147|-8.8556
Athenry|Galway|53.2964|-8.7431
Loughrea|Galway|53.1969|-8.5669
Tralee|Kerry|52.2713|-9.6999
Killarney|Kerry|52.0599|-9.5044
Listowel|Kerry|52.4464|-9.4853
Killorglin|Kerry|52.1067|-9.7853
Naas|Kildare|53.2206|-6.6593
Maynooth|Kildare|53.3813|-6.5918
Leixlip|Kildare|53.3650|-6.4958
Celbridge|Kildare|53.3386|-6.5389
Newbridge|Kildare|53.1819|-6.7967
Kildare|Kildare|53.1569|-6.9110
Athy|Kildare|52.9914|-6.9803
Kilkenny|Kilkenny|52.6541|-7.2448
Portlaoise|Laois|53.0344|-7.2998
Carrick-on-Shannon|Leitrim|53.9469|-8.0900
Limerick|Limerick|52.6638|-8.6267
Raheen|Limerick|52.6230|-8.6600
Castletroy|Limerick|52.6710|-8.5500
Newcastle West|Limerick|52.4492|-9.0611
Longford|Longford|53.7276|-7.7933
Dundalk|Louth|54.0090|-6.4049
Drogheda|Louth|53.7179|-6.3561
Castlebar|Mayo|53.8550|-9.2983
Ballina|Mayo|54.1159|-9.1544
Westport|Mayo|53.8000|-9.5167
Navan|Meath|53.6528|-6.6814
Ashbourne|Meath|53.5116|-6.3973
Dunboyne|Meath|53.4197|-6.4750
Trim|Meath|53.5550|-6.7917
Kells|Meath|53.7264|-6.8792
Monaghan|Monaghan|54.2492|-6.9683
Carrickmacross|Monaghan|53.9767|-6.7189
Tullamore|Offaly|53.2739|-7.4889
Birr|Offaly|53.0914|-7.9133
Roscommon|Roscommon|53.6333|-8.1833
Sligo|Sligo|54.2766|-8.4761
Clonmel|Tipperary|52.3550|-7.7039
Nenagh|Tipperary|52.8619|-8.1967
Thurles|Tipperary|52.6819|-7.8022
Tipperary|Tipperary|52.4736|-8.1619
Waterford|Waterford|52.2593|-7.1101
Dungarvan|Waterford|52.0894|-7.6203
Athlone|Westmeath|53.4239|-7.9407
Mullingar|Westmeath|53.5259|-7.3381
Wexford|Wexford|52.3369|-6.4633
Enniscorthy|Wexford|52.5008|-6.5578
Gorey|Wexford|52.6747|-6.2925
New Ross|Wexford|52.3961|-6.9369
Wicklow|Wicklow|52.9808|-6.0446
Bray|Wicklow|53.2028|-6.0983
Greystones|Wicklow|53.1408|-6.0631
Arklow|Wicklow|52.7931|-6.1414
`;

export const PLACES: Place[] = RAW.trim().split("\n").map((row) => {
  const [name, county, lat, lon] = row.split("|") as [string, string, string, string];
  return { name, county, lat: Number(lat), lon: Number(lon) };
});

export const COUNTIES: string[] = [...new Set(PLACES.map((p) => p.county))].sort();

const BY_NAME = new Map<string, Place>();
for (const place of PLACES) if (!BY_NAME.has(fold(place.name))) BY_NAME.set(fold(place.name), place);
/** The first row of each county is its county town, used as the county's centre. */
const COUNTY_CENTRE = new Map<string, Place>();
for (const place of PLACES) if (!COUNTY_CENTRE.has(fold(place.county))) COUNTY_CENTRE.set(fold(place.county), place);
/** Longest names first, so a longer name wins when two start at the same position. */
const NAME_PATTERNS = [...BY_NAME.entries()]
  .sort((a, b) => b[0].length - a[0].length)
  .map(([key, place]) => ({ place, pattern: new RegExp(`(?:^| )${key}(?: |$)`) }));
/** "Co. Kerry", "County Meath" and bare county names. A county match alone gives a county but no town. */
const COUNTY_PATTERNS = [...COUNTY_CENTRE.entries()].map(([key, place]) => ({ county: place.county, pattern: new RegExp(`(?:^| )(?:(?:co|county) )?${key}(?: |$)`) }));
const ALIASES: Array<[RegExp, string]> = [
  [/\bdun laoghaire\b|\bdunlaoghaire\b/, "dun laoghaire"],
  [/\bdublin \d{1,2}w?\b|\bd\d{1,2}w?\b|\bbaile atha cliath\b/, "dublin"],
  [/\bcarrick on shannon\b/, "carrick on shannon"],
  [/\bport laoise\b/, "portlaoise"]
];

const IRELAND = /\bireland\b|\beire\b|\birl\b/;
const NOT_REPUBLIC = /\bnorthern ireland\b|\bbelfast\b|\bderry\b|\blondonderry\b|\bnew ireland\b/;
/** Countries with towns named Dublin, Kildare, Wexford and so on. */
const NAMESAKE = /\b(?:ohio|oh|california|ca|georgia|ga|texas|tx|usa|united states|us|virginia|va|pennsylvania|pa|ontario|canada|australia|new zealand|jamaica)\b/;
const FOREIGN = new RegExp(`${NAMESAKE.source}|\\b(?:uk|united kingdom|england|scotland|wales)\\b`);

export interface ResolvedLocation {
  /** True when the text names Ireland or a known Irish place and does not name another country. */
  inIreland: boolean;
  county: string | null;
  place: Place | null;
}

const NOWHERE: ResolvedLocation = { inIreland: false, county: null, place: null };

/** One location, e.g. "Sandyford, Dublin 18, Ireland". `namesakeElsewhere`: the full advert location names a namesake country and not Ireland. */
function resolvePart(text: string, namesakeElsewhere: boolean): ResolvedLocation {
  let folded = fold(text);
  if (!folded) return NOWHERE;
  for (const [pattern, canonical] of ALIASES) if (pattern.test(folded)) folded = `${folded} ${canonical}`;
  const namesIreland = IRELAND.test(folded) && !NOT_REPUBLIC.test(folded);
  // The first place named wins ("Cork, Dublin" is Cork); at one position the longest name wins.
  let place: Place | null = null;
  let at = Infinity;
  for (const entry of NAME_PATTERNS) {
    const index = folded.search(entry.pattern);
    if (index >= 0 && index < at) {
      at = index;
      place = entry.place;
    }
  }
  const county = place?.county ?? COUNTY_PATTERNS.find((entry) => entry.pattern.test(folded))?.county ?? null;
  if (!county) return { inIreland: namesIreland, county: null, place: null };
  // "Dublin, OH" and "Kildare, Australia" are not Ireland unless the text also says Ireland.
  if (!namesIreland && (namesakeElsewhere || FOREIGN.test(folded) || NOT_REPUBLIC.test(folded))) return NOWHERE;
  return { inIreland: true, county, place };
}

/**
 * Finds the Irish place and county in an advert location. Locations separated by ";" are resolved one by
 * one, so "Dublin, Ireland; Belfast, Northern Ireland" and "London; Dublin; UK" both count as Dublin.
 */
export function resolveLocation(text: string | null | undefined): ResolvedLocation {
  const whole = fold(text ?? "");
  if (!whole) return NOWHERE;
  const namesakeElsewhere = NAMESAKE.test(whole) && !IRELAND.test(whole.replace(/northern ireland|new ireland/g, ""));
  const parts = (text ?? "").split(";").map((part) => resolvePart(part, namesakeElsewhere)).filter((part) => part.inIreland);
  return parts.find((part) => part.place) ?? parts.find((part) => part.county) ?? parts[0] ?? NOWHERE;
}

/** Resolves a caller-supplied county or town name. Returns undefined when it is not in the gazetteer. */
export function findPlace(name: string): Place | undefined {
  const folded = fold(name).replace(/^(?:co|county) /, "");
  return BY_NAME.get(folded) ?? COUNTY_CENTRE.get(folded) ?? resolveLocation(name).place ?? undefined;
}

export function isCounty(name: string): boolean {
  return COUNTY_CENTRE.has(fold(name).replace(/^(?:co|county) /, ""));
}

export function distanceKm(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const rad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLon = rad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}
