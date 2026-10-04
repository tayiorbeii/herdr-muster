use std::os::unix::fs::PermissionsExt;
use std::process::Command;

#[test]
fn actions_open_their_picker_without_herdr_on_path() {
    let manifest: toml::Value = toml::from_str(include_str!("../herdr-plugin.toml")).unwrap();
    let plugin_id = manifest["id"].as_str().unwrap();
    let dir = tempfile::tempdir().unwrap();
    let herdr = dir.path().join("herdr binary");
    std::fs::write(&herdr, "#!/bin/sh\nprintf '%s\\n' \"$@\"\n").unwrap();
    std::fs::set_permissions(&herdr, std::fs::Permissions::from_mode(0o755)).unwrap();

    for action in manifest["actions"].as_array().unwrap() {
        let argv: Vec<_> = action["command"]
            .as_array()
            .unwrap()
            .iter()
            .map(|arg| arg.as_str().unwrap())
            .collect();
        let output = Command::new(argv[0])
            .args(&argv[1..])
            .env("PATH", "/usr/bin:/bin")
            .env("HERDR_BIN_PATH", &herdr)
            .env("HERDR_PLUGIN_ID", plugin_id)
            .output()
            .unwrap();
        assert!(output.status.success(), "{:?}", output);
        let entrypoint = match action["id"].as_str().unwrap() {
            "open" => "picker",
            "jump-pane" => "jump-pane",
            id => panic!("unexpected action {id}"),
        };
        assert_eq!(
            String::from_utf8(output.stdout).unwrap(),
            format!("plugin\npane\nopen\n--plugin\n{plugin_id}\n--entrypoint\n{entrypoint}\n")
        );
    }
}
