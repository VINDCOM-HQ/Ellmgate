DROP TABLE IF EXISTS dr_restore_pending;
DROP TABLE IF EXISTS deployment_recovery_key;
DELETE FROM __migrations WHERE name = '0220_deployment_recovery_key';
