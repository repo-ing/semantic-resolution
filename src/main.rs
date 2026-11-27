use std::{
    env, fs,
    io::{self, Read, Write},
    path::Path,
    process::{Command, ExitCode},
};

fn run() -> Result<(), Box<dyn std::error::Error>> {
    let args: Vec<_> = env::args().skip(1).collect();
    if args.first().map(String::as_str) == Some("ingest") && !args.iter().any(|s| s == "--help") {
        if args.len() > 2 {
            return Err("usage: resolution ingest [FILE|-]".into());
        }
        let mut source = String::new();
        match args.get(1).map(String::as_str) {
            None | Some("-") => {
                io::stdin().read_to_string(&mut source)?;
            }
            Some(file) => source = fs::read_to_string(file)?,
        }
        serde_json::to_writer(io::stdout().lock(), &resolution::ingest(&source))?;
        io::stdout().write_all(b"\n")?;
    } else if args.is_empty() || args.iter().any(|s| s == "--help") {
        println!("resolution ingest [FILE|-]     Print the immutable source manifest\nresolution read FILE WORDS     Stream a preview and generated claims as NDJSON\nresolution serve [PORT]        Open the local reader (default 4381)\nresolution mcp                 Serve MCP over stdin/stdout\nExamples:\n  resolution ingest notes.txt\n  resolution read notes.txt 60\n  resolution serve 4381\n  resolution mcp");
    } else {
        let entry = Path::new(env!("CARGO_MANIFEST_DIR")).join("dist/main.js");
        let mut command = Command::new("node");
        command
            .arg(entry)
            .args(args)
            .env("RESOLUTION_BIN", env::current_exe()?);
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            return Err(command.exec().into());
        }
        #[cfg(not(unix))]
        {
            if !command.status()?.success() {
                return Err("engine failed".into());
            }
        }
    }
    Ok(())
}

fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("{e}");
            ExitCode::FAILURE
        }
    }
}
