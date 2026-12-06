DROP TABLE IF EXISTS siem_export_ack;
DROP TABLE IF EXISTS siem_export_state;
DELETE FROM __migrations WHERE name = '0213_siem_delivery';
