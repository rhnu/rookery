fn main() {
    // Track additions and removals too, since Vite gives updated assets new filenames.
    println!("cargo::rerun-if-changed=web/dist");
    assert!(
        std::path::Path::new("web/dist/index.html").is_file(),
        "Build the web app first: npm --prefix web ci --include=dev && npm --prefix web run build"
    );
}
