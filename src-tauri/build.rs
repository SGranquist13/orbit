fn main() {
    // Read with `option_env!` in src/updates.rs.
    println!("cargo:rerun-if-env-changed=ORBIT_UPDATER_PUBKEY");
    tauri_build::build()
}
