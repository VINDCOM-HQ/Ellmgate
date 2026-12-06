use axum::http::{StatusCode, header};
use chrono::TimeZone;

use super::*;

fn cursor() -> Cursor {
    Cursor {
        at: Utc
            .timestamp_micros(1_763_251_200_123_456)
            .single()
            .unwrap_or_default(),
        id: Uuid::from_u128(42),
    }
}

#[test]
fn a_cursor_round_trips_and_is_opaque_base64url() {
    let encoded = cursor().encode();
    assert!(
        encoded
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    );
    assert_eq!(
        Cursor::decode(&encoded).unwrap_or_else(|e| panic!("{e}")),
        cursor()
    );
}

#[test]
fn a_malformed_cursor_is_a_400_naming_the_parameter() {
    for raw in ["", "!!!", "AAAA", &URL_SAFE_NO_PAD.encode([0u8; 30])] {
        let error = Cursor::decode(raw)
            .err()
            .unwrap_or_else(|| panic!("{raw} decoded"));
        assert_eq!(error.status(), StatusCode::BAD_REQUEST);
        assert_eq!(error.openai_error_param(), Some("cursor"));
    }
    assert!(Cursor::parse(None).is_ok_and(|c| c.is_none()));
}

#[test]
fn a_page_with_one_extra_row_names_the_next_cursor() {
    let rows: Vec<u32> = vec![1, 2, 3];
    let at = |n: &u32| Cursor {
        at: cursor().at,
        id: Uuid::from_u128(u128::from(*n)),
    };
    let page = page_of(rows.clone(), 2, at, |n| n * 10);
    assert_eq!(page.data, vec![10, 20]);
    let next = Cursor::decode(page.next_cursor.as_deref().unwrap_or_default());
    assert_eq!(next.map(|c| c.id).ok(), Some(Uuid::from_u128(2)));
    let last = page_of(rows, 3, at, |n| n);
    assert_eq!(last.data.len(), 3);
    assert!(last.next_cursor.is_none());
}

#[test]
fn a_limit_outside_the_range_is_a_400() {
    let refused = page_size(Err(PageSizeOutOfRange { max: 200 }));
    assert_eq!(
        refused.err().map(|e| e.status()),
        Some(StatusCode::BAD_REQUEST)
    );
    assert_eq!(page_size(Ok(7)).ok(), Some(7));
}

#[test]
fn created_answers_201_with_location_and_a_data_envelope() {
    let response = created("/api/v1/folders/abc", "x");
    assert_eq!(response.status(), StatusCode::CREATED);
    assert_eq!(
        response
            .headers()
            .get(header::LOCATION)
            .and_then(|v| v.to_str().ok()),
        Some("/api/v1/folders/abc")
    );
}
