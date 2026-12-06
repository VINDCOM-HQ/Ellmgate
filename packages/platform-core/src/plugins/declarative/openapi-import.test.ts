import { describe, it, expect } from "bun:test"
import { importOpenApi } from "./openapi-import"
import { parseManifest, type HttpTool } from "./schema"

const PETSTORE = {
  openapi: "3.0.3",
  info: { title: "Pet Store", description: "A sample pet API" },
  servers: [{ url: "https://api.petstore.example.com/v1" }],
  paths: {
    "/pets": {
      get: {
        operationId: "listPets",
        summary: "List pets",
        parameters: [
          { name: "limit", in: "query", required: false, schema: { type: "integer" }, description: "Max results" },
          { name: "status", in: "query", schema: { type: "string", enum: ["available", "sold"] } },
        ],
      },
      post: {
        operationId: "createPet",
        summary: "Create a pet",
        requestBody: {
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["name"],
                properties: {
                  name: { type: "string", description: "Pet name" },
                  age: { type: "integer" },
                },
              },
            },
          },
        },
      },
    },
    "/pets/{petId}": {
      get: {
        operationId: "getPet",
        summary: "Get a pet",
        parameters: [{ name: "petId", in: "path", required: true, schema: { type: "string" } }],
      },
    },
  },
}

describe("importOpenApi", () => {
  it("produces a schema-valid manifest for a typical spec", () => {
    const { manifest, warnings } = importOpenApi(PETSTORE)
    const result = parseManifest(manifest)
    expect(result.ok).toBe(true)
    expect(warnings).toEqual([])
  })

  it("derives name, description, and allowed hosts from the document", () => {
    const { manifest } = importOpenApi(PETSTORE)
    expect(manifest.name).toBe("pet-store")
    expect(manifest.description).toBe("A sample pet API")
    expect(manifest.allowedHosts).toEqual(["api.petstore.example.com"])
  })

  it("maps path parameters into the URL with urlencode", () => {
    const { manifest } = importOpenApi(PETSTORE)
    const result = parseManifest(manifest)
    const getPet = result.manifest?.tools.find((t) => t.name === "get_pet") as HttpTool | undefined
    expect(getPet?.request?.url).toBe("https://api.petstore.example.com/v1/pets/{{ input.pet_id | urlencode }}")
    expect(getPet?.input?.pet_id).toEqual({ type: "string", required: true })
  })

  it("maps query parameters, enums, and required flags", () => {
    const { manifest } = importOpenApi(PETSTORE)
    const result = parseManifest(manifest)
    const listPets = result.manifest?.tools.find((t) => t.name === "list_pets") as HttpTool | undefined
    expect(listPets).toBeDefined()
    expect(listPets?.request?.query).toEqual({
      limit: "{{ input.limit | urlencode }}",
      status: "{{ input.status | urlencode }}",
    })
    expect(listPets?.input?.limit).toMatchObject({ type: "integer" })
    expect(listPets?.input?.status).toMatchObject({ type: "string", enum: ["available", "sold"] })
  })

  it("maps a JSON request body into a templated object", () => {
    const { manifest } = importOpenApi(PETSTORE)
    const result = parseManifest(manifest)
    const createPet = result.manifest?.tools.find((t) => t.name === "create_pet") as HttpTool | undefined
    expect(createPet?.request?.method).toBe("POST")
    expect(createPet?.request?.body).toEqual({ name: "{{ input.name }}", age: "{{ input.age }}" })
    expect(createPet?.input?.name).toMatchObject({ type: "string", required: true })
  })

  it("uses baseUrlOverride when no servers are present and warns", () => {
    const doc = { info: { title: "No Servers" }, paths: { "/ping": { get: { operationId: "ping" } } } }
    const withOverride = importOpenApi(doc, { baseUrlOverride: "https://svc.example.com" })
    expect(withOverride.manifest.allowedHosts).toEqual(["svc.example.com"])

    const withoutOverride = importOpenApi(doc)
    expect(withoutOverride.warnings.some((w) => /No servers/.test(w))).toBe(true)
  })

  it("dedupes colliding tool names", () => {
    const doc = {
      info: { title: "Dup" },
      servers: [{ url: "https://d.example.com" }],
      paths: {
        "/a": { get: {} },
        "/b": { get: {} },
      },
    }
    const { manifest } = importOpenApi(doc)
    const names = (manifest.tools as { name: string }[]).map((t) => t.name)
    expect(new Set(names).size).toBe(names.length)
  })

  it("substitutes server variables with their defaults", () => {
    const doc = {
      info: { title: "Vars" },
      servers: [
        {
          url: "https://{region}.example.com",
          variables: { region: { default: "us" } },
        },
      ],
      paths: { "/x": { get: { operationId: "x" } } },
    }
    const { manifest } = importOpenApi(doc)
    expect(manifest.allowedHosts).toEqual(["us.example.com"])
  })

  it("throws on a non-object document", () => {
    expect(() => importOpenApi("not a doc")).toThrow(/must be an object/)
  })
})
