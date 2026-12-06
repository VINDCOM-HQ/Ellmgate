-- Fix free tier seat limit: should be 5, not 1
ALTER TABLE tenant ALTER COLUMN license_max_seats SET DEFAULT 5;
UPDATE tenant SET license_max_seats = 5 WHERE license_tier = 'free' AND license_max_seats = 1;
