#!/usr/bin/env bash
# Build the SBF program, then run the Rust suites. The LiteSVM tests embed target/deploy/serein.so,
# so running `cargo test` alone after a source edit would exercise the previous binary.
set -euo pipefail
cd "$(dirname "$0")/.."
cargo build-sbf --manifest-path programs/serein/Cargo.toml --tools-version v1.57 --arch v3
cargo test --locked "$@"
