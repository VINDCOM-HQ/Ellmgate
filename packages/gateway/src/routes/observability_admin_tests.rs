use super::*;

fn ids(count: u128) -> Vec<Uuid> {
    (1..=count).map(Uuid::from_u128).collect()
}

fn page_of(
    items: &[Uuid],
    query: SessionMessagesQuery,
) -> std::result::Result<MessagePage<Uuid>, PageError> {
    page_messages(items.to_vec(), &query, |item| *item)
}

#[test]
fn the_first_page_holds_the_newest_messages_in_order_and_points_at_older_ones() {
    let items = ids(5);
    let page = page_of(
        &items,
        SessionMessagesQuery {
            cursor: None,
            limit: Some(2),
        },
    )
    .unwrap_or_else(|_| panic!("page"));
    assert_eq!(page.data, items[3..].to_vec());
    assert!(page.next_cursor.is_some());
}

#[test]
fn following_next_cursor_walks_every_message_once_newest_page_first() {
    let items = ids(5);
    let mut cursor = None;
    let mut seen = Vec::new();
    loop {
        let page = page_of(
            &items,
            SessionMessagesQuery {
                cursor,
                limit: Some(2),
            },
        )
        .unwrap_or_else(|_| panic!("page"));
        seen.insert(0, page.data);
        match page.next_cursor {
            Some(next) => cursor = Some(next),
            None => break,
        }
    }
    assert_eq!(seen.concat(), items);
}

#[test]
fn the_last_page_has_no_next_cursor() {
    let items = ids(2);
    let page = page_of(
        &items,
        SessionMessagesQuery {
            cursor: None,
            limit: None,
        },
    )
    .unwrap_or_else(|_| panic!("page"));
    assert_eq!(page.data.len(), 2);
    assert_eq!(page.next_cursor, None);
}

#[test]
fn a_limit_outside_the_range_or_an_unknown_cursor_is_refused() {
    let items = ids(2);
    for limit in [0, MAX_LIMIT + 1] {
        assert!(
            page_of(
                &items,
                SessionMessagesQuery {
                    cursor: None,
                    limit: Some(limit)
                }
            )
            .is_err()
        );
    }
    for cursor in ["not base64!", "AAAA"] {
        let query = SessionMessagesQuery {
            cursor: Some(cursor.into()),
            limit: None,
        };
        assert!(page_of(&items, query).is_err());
    }
}

#[test]
fn the_page_serialises_in_camel_case_with_a_null_last_cursor() {
    let page = MessagePage {
        data: vec![1_u8],
        next_cursor: None,
    };
    let value = serde_json::to_value(page).unwrap_or_default();
    assert_eq!(
        value,
        serde_json::json!({ "data": [1], "nextCursor": null })
    );
}
