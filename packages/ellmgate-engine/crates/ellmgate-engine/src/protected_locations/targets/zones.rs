use super::*;

fn zone_paths(resolver: &Resolver<'_>, zone: &Zone) -> Option<Vec<String>> {
    let bases = resolver.walk(&zone.cwd, Dialect::Posix)?;
    let expanded = resolver.expand(
        &zone.word,
        Dialect::Posix,
        bases.first().map(PathBuf::as_path),
    )?;
    Some(
        bases
            .iter()
            .map(|base| {
                resolver.env.key(&paths::lexical(&paths::joined(
                    resolver.env,
                    base,
                    &expanded,
                )))
            })
            .collect(),
    )
}

fn inside_zone(resolver: &Resolver<'_>, found: &Found, zones: &[String]) -> Option<Change> {
    let (path, change) = match found {
        Found::Path(path, change) => (path.clone(), *change),
        Found::Pattern(pattern, change, _) => (PathBuf::from(pattern), *change),
        _ => return None,
    };
    let key = resolver.env.key(&path);
    zones
        .iter()
        .any(|zone| within(&key, zone))
        .then_some(change)
}

pub(super) fn zone_conflict(resolver: &Resolver<'_>, analysis: &Analysis) -> Option<Found> {
    let first = analysis
        .locations
        .zones
        .iter()
        .map(|zone| zone.ordinal)
        .min()?;
    let writes: Vec<(usize, Vec<Found>)> = analysis
        .locations
        .located
        .iter()
        .filter(|located| located.ordinal > first && located.reach != Reach::Remove)
        .map(|located| (located.ordinal, resolver.resolve(located)))
        .collect();
    analysis.locations.zones.iter().find_map(|zone| {
        let mut later = writes
            .iter()
            .filter(|(ordinal, _)| *ordinal > zone.ordinal)
            .peekable();
        later.peek()?;
        let Some(paths) = zone_paths(resolver, zone) else {
            return Some(Found::Unresolved(Change::Write));
        };
        later
            .flat_map(|(_, found)| found.iter())
            .find_map(|found| inside_zone(resolver, found, &paths))
            .map(Found::Unresolved)
    })
}
