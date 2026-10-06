use std::os::unix::fs::PermissionsExt;
use std::process::Command;

#[test]
fn installed_entrypoints_survive_removal_of_build_artifacts() {
    let manifest: toml::Value = toml::from_str(include_str!("../herdr-plugin.toml")).unwrap();
    let plugin = tempfile::tempdir().unwrap();
    let tools = tempfile::tempdir().unwrap();
    let cargo = tools.path().join("cargo");
    // Model Cargo's separate build-output and installation directories without
    // compiling another copy of the project during this regression test.
    std::fs::write(
        &cargo,
        "#!/bin/sh\nset -eu\nif [ \"$1\" = install ]; then\n  dest=bin\nelse\n  dest=target/release\nfi\nmkdir -p \"$dest\" target\nprintf '#!/bin/sh\\nprintf \"muster installed\\\\n\"\\n' > \"$dest/herdr-muster\"\nchmod 755 \"$dest/herdr-muster\"\n",
    )
    .unwrap();
    std::fs::set_permissions(&cargo, std::fs::Permissions::from_mode(0o755)).unwrap();
    for build in manifest["build"].as_array().unwrap() {
        let argv: Vec<_> = build["command"]
            .as_array()
            .unwrap()
            .iter()
            .map(|s| s.as_str().unwrap())
            .collect();
        let status = Command::new(argv[0])
            .args(&argv[1..])
            .current_dir(plugin.path())
            .env("PATH", format!("{}:/usr/bin:/bin", tools.path().display()))
            .status()
            .unwrap();
        assert!(status.success());
    }
    std::fs::remove_dir_all(plugin.path().join("target")).unwrap();
    for pane in manifest["panes"].as_array().unwrap() {
        let argv: Vec<_> = pane["command"]
            .as_array()
            .unwrap()
            .iter()
            .map(|s| s.as_str().unwrap())
            .collect();
        let output = Command::new(argv[0])
            .args(&argv[1..])
            .current_dir(plugin.path())
            .output()
            .unwrap_or_else(|err| panic!("entrypoint {} failed after purge: {err}", pane["id"]));
        assert!(output.status.success());
        assert_eq!(output.stdout, b"muster installed\n");
    }
}
