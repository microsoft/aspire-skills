import assert from "node:assert/strict";
import test from "node:test";
import {
    classifyAspireResourceKind,
    classifyServiceKind,
    isCompatibleAspireResourceType,
    isDotNetType,
} from "../../extensions/aspireify/ui/resource-types.js";

test("explicit non-.NET runtimes outrank language-neutral gRPC and worker labels", () => {
    for (const [type, kind] of [
        ["Node.js gRPC service", "node"],
        ["TypeScript gRPC API", "node"],
        ["Node.js worker service", "node"],
        ["Python gRPC server", "python"],
        ["Python worker service", "python"],
        ["Java gRPC service", "java"],
        ["Java worker service", "java"],
        ["Spring Boot worker service", "java"],
        ["Rust gRPC server", "rust"],
        ["Rust worker service", "rust"],
        ["Tonic gRPC service", "rust"],
        ["gRPC container image", "container"],
    ]) {
        assert.equal(classifyServiceKind(type), kind, type);
        assert.equal(isDotNetType(type), false, `${type} must not default to .NET Service Defaults`);
    }
    assert.equal(isCompatibleAspireResourceType("Node.js gRPC service", "node.js"), true);
    assert.equal(isCompatibleAspireResourceType("Node.js gRPC service", ".net project"), false);
    assert.equal(isCompatibleAspireResourceType("Java gRPC service", "Java"), true);
    assert.equal(isCompatibleAspireResourceType("Java gRPC service", ".NET project"), false);
    assert.equal(isCompatibleAspireResourceType("Rust gRPC server", "Rust"), true);
    assert.equal(isCompatibleAspireResourceType("Rust gRPC server", ".NET project"), false);
});

test("Java and Rust services classify as project resources with scoped compatible Aspire types", () => {
    for (const [type, kind] of [
        ["Java", "java"],
        ["Java app", "java"],
        ["Spring Boot", "java"],
        ["Quarkus", "java"],
        ["Maven JAR", "java"],
        ["Gradle app", "java"],
        ["Rust", "rust"],
        ["Rust app", "rust"],
        ["Cargo binary", "rust"],
        ["Axum API", "rust"],
    ]) {
        assert.equal(classifyServiceKind(type), kind, type);
        assert.equal(classifyAspireResourceKind(type), "project", type);
    }

    // Word-boundary guards: JavaScript stays Node.js and "Trusted" does not match Rust.
    assert.equal(classifyServiceKind("JavaScript API"), "node");
    assert.equal(classifyServiceKind("Trusted gRPC service"), "dotnet");

    assert.equal(isCompatibleAspireResourceType("Java", "Java", "Spring Boot"), true);
    assert.equal(isCompatibleAspireResourceType("Java", "Spring Boot", "Spring Boot"), true);
    assert.equal(isCompatibleAspireResourceType("Java", "Container", "Spring Boot"), true);
    assert.equal(isCompatibleAspireResourceType("Java", "Executable", "Spring Boot"), true);
    assert.equal(isCompatibleAspireResourceType("Java", "Quarkus", "Spring Boot"), false);
    assert.equal(isCompatibleAspireResourceType("Java", "Rust", "Spring Boot"), false);
    assert.equal(isCompatibleAspireResourceType("Java", "Quarkus", "Quarkus"), true);
    assert.equal(isCompatibleAspireResourceType("Java", "Spring Boot", "Quarkus"), false);
    assert.equal(isCompatibleAspireResourceType("Rust", "Rust", "Axum"), true);
    assert.equal(isCompatibleAspireResourceType("Rust", "Rust app", "Axum"), true);
    assert.equal(isCompatibleAspireResourceType("Rust", "Container", "Axum"), true);
    assert.equal(isCompatibleAspireResourceType("Rust", "Executable", "Axum"), true);
    assert.equal(isCompatibleAspireResourceType("Rust", "Java", "Axum"), false);
});

test(".NET evidence and unqualified .NET template labels still classify as .NET", () => {
    for (const type of [
        "ASP.NET Core gRPC",
        ".NET Worker Service",
        "C# gRPC service",
        ".NET MAUI",
        "Worker Service",
        "gRPC service",
    ]) {
        assert.equal(classifyServiceKind(type), "dotnet", type);
        assert.equal(isCompatibleAspireResourceType(type, ".net project"), true, type);
    }
});
