use super::*;

#[test]
fn an_encoded_absolute_path_decodes_to_itself() {
    assert_eq!(
        decode("%2Fhome%2Fdev%2Fprojects%2Fatlas"),
        Ok(String::from("/home/dev/projects/atlas"))
    );
    assert_eq!(decode("/plain/ascii"), Ok(String::from("/plain/ascii")));
    assert_eq!(
        decode("C%3A%5CUsers%5Cdev%5Cwork"),
        Ok(String::from("C:\\Users\\dev\\work"))
    );
    assert_eq!(
        decode("%2Fhome%2Fdev%2F%25weird%20name"),
        Ok(String::from("/home/dev/%weird name"))
    );
    assert_eq!(
        decode("%2Fhome%2F%C3%A9t%C3%A9"),
        Ok(String::from("/home/été"))
    );
}

#[test]
fn encode_and_decode_round_trip_percent_spaces_and_non_ascii() {
    for path in ["/a b/c", "/50%/off", "/home/été/日本", "C:\\work\\x"] {
        assert_eq!(decode(&encode(path)), Ok(path.to_string()), "{path}");
    }
}

#[test]
fn relative_parent_nul_control_and_broken_encodings_are_refused() {
    for raw in [
        "relative/path",
        "%2Fsrv%2F..%2Fetc",
        "/srv/../etc",
        "%2Fhome%00",
        "%2Fhome%0A",
        "%2Fhome%2",
        "%2Fhome%ZZ",
        "%2F%FF%FE",
        "",
    ] {
        assert_eq!(decode(raw), Err(InvalidWorkspace), "{raw}");
    }
}

#[test]
fn the_header_is_optional_but_a_bad_one_is_refused() {
    let mut headers = HeaderMap::new();
    assert_eq!(from_headers(&headers), Ok(None));
    headers.insert(WORKSPACE_HEADER, "%2Fwork".parse().expect("header"));
    assert_eq!(from_headers(&headers), Ok(Some(String::from("/work"))));
    headers.insert(WORKSPACE_HEADER, "work".parse().expect("header"));
    assert_eq!(from_headers(&headers), Err(InvalidWorkspace));
}
