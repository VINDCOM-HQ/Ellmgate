import { describe, expect, it } from "bun:test"
import { ENTERPRISE_ROOT, buildArguments, dockerTag, imageName, imageVersion, parseRequest } from "./build-image"

describe("imageVersion", () => {
  it("marks an unstamped build as local on the release line", () => {
    expect(imageVersion("0.1.0", undefined)).toBe("0.1.0+local")
    expect(imageVersion("0.1.0", "  ")).toBe("0.1.0+local")
  })

  it("takes a stamped version on the release line", () => {
    expect(imageVersion("0.1.0", "0.1.0-dev.202611170130")).toBe("0.1.0-dev.202611170130")
    expect(imageVersion("0.1.0", " 0.1.0 ")).toBe("0.1.0")
  })

  it("refuses a version that is not SemVer", () => {
    expect(() => imageVersion("0.1.0", "v0.1.0")).toThrow("is not a SemVer version")
  })

  it("refuses a version on another release line", () => {
    expect(() => imageVersion("0.1.0", "0.2.0")).toThrow("is not on the release line 0.1.0")
  })
})

describe("imageName", () => {
  it("names Community images after their folder", () => {
    expect(imageName("packages/gateway/Dockerfile")).toBe("ellmgate-gateway")
    expect(imageName("./packages/admin-console/Dockerfile")).toBe("ellmgate-admin-console")
  })

  it("marks Enterprise images once", () => {
    expect(imageName(`${ENTERPRISE_ROOT}/sample-host/Dockerfile`)).toBe("ellmgate-sample-host-enterprise")
    expect(imageName(`${ENTERPRISE_ROOT}/sample-enterprise/Dockerfile`)).toBe("ellmgate-sample-enterprise")
    expect(imageName(`${ENTERPRISE_ROOT}\\deploy\\sample\\Dockerfile`)).toBe("ellmgate-sample-enterprise")
  })

  it("refuses a path with no folder", () => {
    expect(() => imageName("Dockerfile")).toThrow("cannot name an image")
  })
})

describe("buildArguments", () => {
  it("passes the version build argument and a tag Docker accepts", () => {
    expect(dockerTag("0.1.0+local")).toBe("0.1.0_local")
    expect(buildArguments({ dockerfile: "packages/gateway/Dockerfile", context: "." }, "0.1.0+local")).toEqual([
      "build",
      "--file",
      "packages/gateway/Dockerfile",
      "--build-arg",
      "ELLMGATE_VERSION=0.1.0+local",
      "--tag",
      "ellmgate-gateway:0.1.0_local",
      ".",
    ])
  })

  it("keeps an explicit tag", () => {
    expect(buildArguments({ dockerfile: "a/Dockerfile", context: "a", tag: "x:y" }, "0.1.0")).toContain("x:y")
  })
})

describe("parseRequest", () => {
  it("reads the Dockerfile and options", () => {
    expect(parseRequest(["packages/gateway/Dockerfile", "--tag", "gw:dev"])).toEqual({
      dockerfile: "packages/gateway/Dockerfile",
      context: ".",
      tag: "gw:dev",
      buildArgs: [],
    })
    expect(parseRequest(["--context", "packages/webui", "packages/webui/Dockerfile"])).toEqual({
      dockerfile: "packages/webui/Dockerfile",
      context: "packages/webui",
      tag: undefined,
      buildArgs: [],
    })
  })

  it("collects extra build arguments in order", () => {
    const request = parseRequest([
      "packages/webui/Dockerfile",
      "--build-arg",
      "VITE_ELLMGATE_GATEWAY_URL=https://gateway.example",
      "--build-arg",
      "EXTRA=1",
    ])
    expect(request.buildArgs).toEqual(["VITE_ELLMGATE_GATEWAY_URL=https://gateway.example", "EXTRA=1"])
    expect(buildArguments(request, "0.1.0")).toEqual([
      "build",
      "--file",
      "packages/webui/Dockerfile",
      "--build-arg",
      "ELLMGATE_VERSION=0.1.0",
      "--build-arg",
      "VITE_ELLMGATE_GATEWAY_URL=https://gateway.example",
      "--build-arg",
      "EXTRA=1",
      "--tag",
      "ellmgate-webui:0.1.0",
      ".",
    ])
  })

  it("refuses a malformed or reserved build argument", () => {
    expect(() => parseRequest(["a/Dockerfile", "--build-arg", "novalue"])).toThrow("NAME=value")
    expect(() => parseRequest(["a/Dockerfile", "--build-arg", "lower=1"])).toThrow("NAME=value")
    expect(() => parseRequest(["a/Dockerfile", "--build-arg", "ELLMGATE_VERSION=9.9.9"])).toThrow(
      "comes from release/version.json",
    )
  })

  it("refuses missing or extra arguments", () => {
    expect(() => parseRequest([])).toThrow("usage")
    expect(() => parseRequest(["a/Dockerfile", "b/Dockerfile"])).toThrow("unexpected b/Dockerfile")
    expect(() => parseRequest(["a/Dockerfile", "--tag"])).toThrow("--tag needs a value")
    expect(() => parseRequest(["a/Dockerfile", "--push"])).toThrow("unexpected --push")
  })
})
