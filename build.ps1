# Build Rust WebAssembly core for WebAR
$ErrorActionPreference = "Stop"
Push-Location "$PSScriptRoot\rust-ar-core"
cargo build --target wasm32-unknown-unknown --release
Pop-Location
New-Item -ItemType Directory -Force -Path "$PSScriptRoot\pkg" | Out-Null
Copy-Item "$PSScriptRoot\rust-ar-core\target\wasm32-unknown-unknown\release\ar_core.wasm" "$PSScriptRoot\pkg\ar_core.wasm" -Force
Write-Host "Built pkg/ar_core.wasm successfully!"
