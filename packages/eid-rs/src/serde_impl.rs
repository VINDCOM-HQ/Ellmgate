use std::fmt;

use serde::de::{self, Visitor};
use serde::{Deserialize, Deserializer, Serialize, Serializer};

use crate::eid::Eid;

impl Serialize for Eid {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.collect_str(self)
    }
}

struct EidVisitor;

impl Visitor<'_> for EidVisitor {
    type Value = Eid;

    fn expecting(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("an EID1 identifier string")
    }

    fn visit_str<E: de::Error>(self, value: &str) -> Result<Eid, E> {
        Eid::parse(value).map_err(E::custom)
    }
}

impl<'de> Deserialize<'de> for Eid {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        deserializer.deserialize_str(EidVisitor)
    }
}
