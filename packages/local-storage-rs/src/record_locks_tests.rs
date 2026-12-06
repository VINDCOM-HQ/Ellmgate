use std::path::Path;

use super::{reading, writing};

#[test]
fn a_record_being_written_cannot_be_opened_for_reading_until_the_write_ends() {
    let path = Path::new("C:/store/session/record.json");
    let write = writing(path);
    assert!(super::stripe(path).try_read().is_err());
    drop(write);
    let read = reading(path);
    assert!(super::stripe(path).try_write().is_err());
    drop(read);
    drop(writing(path));
}

#[test]
fn readers_of_one_record_do_not_wait_for_each_other() {
    let path = Path::new("C:/store/message/one.json");
    let first = reading(path);
    let second = super::stripe(path).try_read();
    assert!(second.is_ok());
    drop(second);
    drop(first);
}

#[test]
fn the_same_record_always_maps_to_the_same_lock() {
    let path = Path::new("C:/store/part/msg/prt.json");
    assert!(std::ptr::eq(super::stripe(path), super::stripe(path)));
}
