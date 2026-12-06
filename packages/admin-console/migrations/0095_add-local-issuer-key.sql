CREATE TABLE IF NOT EXISTS "local_issuer_key" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "kid" varchar(64) NOT NULL UNIQUE,
  "alg" varchar(16) NOT NULL DEFAULT 'RS256',
  "private_key_enc" text NOT NULL,
  "public_jwk" jsonb NOT NULL,
  "active" boolean NOT NULL DEFAULT true,
  "created_at" timestamp with time zone NOT NULL DEFAULT now()
);
