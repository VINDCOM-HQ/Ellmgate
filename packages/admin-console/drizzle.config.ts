import { defineConfig } from "drizzle-kit"

export default defineConfig({
  strict: true,
  schema: ["./src/schema/*.sql.ts"],
  verbose: true,
  dialect: "postgresql",
  dbCredentials: {
    url: process.env.DATABASE_URL!,
  },
})
