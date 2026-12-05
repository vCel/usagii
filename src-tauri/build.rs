fn main() {
    let target = std::env::var("TARGET").expect("Cargo target triple");
    let stamp_path = format!("binaries/usagii-engine-{target}.exe.build-stamp");
    println!("cargo:rerun-if-changed={stamp_path}");
    match std::fs::read_to_string(&stamp_path) {
        Ok(stamp) => println!("cargo:rustc-env=USAGII_ENGINE_BUILD_STAMP={}", stamp.trim()),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
        Err(err) => panic!("cannot read engine build stamp at {stamp_path}: {err}"),
    }
    tauri_build::build();
}
