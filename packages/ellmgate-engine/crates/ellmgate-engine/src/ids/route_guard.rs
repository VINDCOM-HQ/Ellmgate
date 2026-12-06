use axum::extract::{FromRequestParts, MatchedPath, RawPathParams, Request};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};

use super::InvalidId;

const UNCLASSIFIED_FIELD: &str = "id";

pub(crate) use crate::route_catalog::Param;

#[cfg(test)]
pub(crate) fn routes() -> Vec<(&'static str, &'static [(&'static str, Param)])> {
    crate::route_catalog::parameterised_routes()
}

fn classify(route: &str, name: &str) -> Option<(&'static str, Param)> {
    crate::route_catalog::id_params(route)
        .and_then(|params| params.iter().find(|(param, _)| *param == name))
        .copied()
}

fn check(route: &str, params: &RawPathParams) -> Result<(), InvalidId> {
    for (name, value) in params.iter() {
        match classify(route, name) {
            Some((_, Param::Opaque(_))) => {}
            Some((field, Param::Id(kind))) => super::require(value, kind, field)?,
            None => return Err(InvalidId::new(UNCLASSIFIED_FIELD)),
        }
    }
    Ok(())
}

pub async fn guard(request: Request, next: Next) -> Response {
    let (mut parts, body) = request.into_parts();
    let route = parts
        .extensions
        .get::<MatchedPath>()
        .map(|matched| matched.as_str().to_owned());
    let verdict = match RawPathParams::from_request_parts(&mut parts, &()).await {
        Ok(params) if params.iter().next().is_none() => Ok(()),
        Ok(params) => match route.as_deref() {
            Some(route) => check(route, &params),
            None => Err(InvalidId::new(UNCLASSIFIED_FIELD)),
        },
        Err(_) if route.as_deref().is_some_and(|route| !route.contains(':')) => Ok(()),
        Err(_) => Err(InvalidId::new(UNCLASSIFIED_FIELD)),
    };
    match verdict {
        Ok(()) => next.run(Request::from_parts(parts, body)).await,
        Err(rejection) => rejection.into_response(),
    }
}
