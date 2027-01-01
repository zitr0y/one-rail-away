// Required wording for the German feed; also shown in the map attribution.
export const DATA_CREDIT =
  "Timetable data: DELFI e.V. via GTFS.DE, CC BY 4.0 (modified)";

// Hand-kept in sync with docs/data-sources.md (backlog BA).
export const DATA_SOURCES_URL =
  "https://github.com/zitr0y/one-rail-away/blob/main/docs/data-sources.md";

export const IN_USE: { operator: string; country: string }[] = [
  { operator: "DB", country: "Germany" },
  { operator: "FlixTrain", country: "Germany" },
  { operator: "FlixBus", country: "Europe, optional; ODbL 1.0" },
  { operator: "SNCF", country: "France" },
  { operator: "ÖBB", country: "Austria" },
  { operator: "SBB", country: "Switzerland" },
  { operator: "NS", country: "Netherlands" },
  { operator: "Rejseplanen", country: "Denmark" },
  { operator: "CP", country: "Portugal" },
  { operator: "Trenitalia", country: "Italy" },
  { operator: "Renfe", country: "Spain" },
  { operator: "PKP", country: "Poland" },
  { operator: "SNCB/NMBS", country: "Belgium" },
  { operator: "Železnice Slovenskej republiky", country: "Slovakia" },
  { operator: "ČD, RegioJet, Leo Express and others", country: "Czechia" },
];

export const WANTED_COUNTRIES: string[] = [
  "Slovakia", "Hungary", "Slovenia", "Croatia",
  "Luxembourg", "Great Britain", "Ukraine", "Romania", "Lithuania",
];

export const WANTED_OPERATORS: { operator: string; where: string }[] = [
  { operator: "Italo", where: "Italy" },
  { operator: "Ouigo España", where: "Spain" },
  { operator: "iryo", where: "Spain" },
  { operator: "WESTbahn", where: "Austria" },
];
