#!/usr/bin/env node
/**
 * Helper to store a local vault secret for opencode-bot.
 *
 * - File mode: $XDG_CONFIG_HOME/opencode-bot/secrets/<name> (0700 dir, 0600 file)
 * - Keyring mode (Linux): secret-tool service opencode-bot, username <name>
 *
 * The secret is read from a hidden interactive TTY prompt or stdin (`--stdin`)
 * and is never passed in argv. On success only the source spec is printed.
 */

import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  accessSync,
  chmodSync,
  closeSync,
  constants as fsConstants,
  fchmodSync,
  lstatSync,
  mkdirSync,
  openSync,
  renameSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

const NAME_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;
const MAX_SECRET_BYTES = 2560;
const MAX_STDIN_BYTES = 16 * 1024;
const MAX_INTERACTIVE_BYTES = 8 * 1024;
const KEYRING_SERVICE = "opencode-bot";
const KEYRING_TIMEOUT_MS = 10_000;

const USAGE = [
  "Usage: opencode-bot-vault-secret <name> [--mode auto|keyring|file] [--stdin] [--force]",
  "",
  "Stores a secret for the opencode-bot local vault and prints its source spec.",
  "  <name>          Secret name ([A-Za-z0-9._-]{1,64})",
  "  --mode          auto (default: keyring on Linux when secret-tool exists, else file), keyring or file",
  "  --stdin         Read the secret from stdin instead of a hidden TTY prompt",
  "  --force         Overwrite an existing file-mode secret",
  "",
  "The secret is never passed on the command line. Example:",
  "  printf '%s' \"$TOKEN\" | opencode-bot-vault-secret example-token --mode file --stdin",
].join("\n");

class CliError extends Error {}

function parseArgs(argv) {
  let name = "";
  let mode = "auto";
  let fromStdin = false;
  let force = false;
  let help = false;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--help" || arg === "-h") {
      help = true;
      continue;
    }
    if (arg === "--stdin") {
      fromStdin = true;
      continue;
    }
    if (arg === "--force") {
      force = true;
      continue;
    }
    if (arg === "--mode" || arg.startsWith("--mode=")) {
      let value;
      if (arg === "--mode") {
        index += 1;
        value = argv[index];
        if (value === undefined) throw new CliError("--mode requires a value (auto, keyring or file).");
      } else {
        value = arg.slice("--mode=".length);
      }
      const lower = String(value).toLowerCase();
      if (lower !== "auto" && lower !== "keyring" && lower !== "file") {
        throw new CliError("--mode must be auto, keyring or file.");
      }
      mode = lower;
      continue;
    }
    if (arg.startsWith("-")) throw new CliError(`Unknown option ${arg}.`);
    if (name.length > 0) throw new CliError("Only one <name> argument is allowed.");
    name = arg;
  }
  return { name, mode, fromStdin, force, help };
}

function stripOneTrailingNewline(value) {
  return value.replace(/\r?\n$/, "");
}

function validateSecret(secret) {
  if (typeof secret !== "string" || secret.trim().length === 0) {
    throw new CliError("Secret cannot be empty or whitespace only.");
  }
  if (Buffer.byteLength(secret, "utf8") > MAX_SECRET_BYTES) {
    throw new CliError(`Secret must be ${MAX_SECRET_BYTES} UTF-8 bytes or fewer.`);
  }
  if (/[\u0000-\u001f\u007f]/.test(secret)) {
    throw new CliError("Secret must not contain control characters.");
  }
}

function readStdinSecret() {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let tooLarge = false;
    process.stdin.on("data", (chunk) => {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), "utf8");
      total += buffer.length;
      if (total > MAX_STDIN_BYTES) {
        tooLarge = true;
        return;
      }
      chunks.push(buffer);
    });
    process.stdin.on("end", () => {
      if (tooLarge) {
        reject(new CliError("Secret input is too large."));
        return;
      }
      const buffer = Buffer.concat(chunks);
      let decoded;
      try {
        decoded = new TextDecoder("utf-8", { fatal: true }).decode(buffer);
      } catch {
        reject(new CliError("Secret input is not valid UTF-8."));
        return;
      }
      resolve(stripOneTrailingNewline(decoded));
    });
    process.stdin.on("error", () => reject(new CliError("Could not read the secret from stdin.")));
  });
}

function promptHiddenSecret(name) {
  if (!process.stdin.isTTY || typeof process.stdin.setRawMode !== "function") {
    throw new CliError("stdin is not a TTY; pass --stdin to read the secret from a pipe.");
  }
  process.stderr.write(`Secret for ${name} (input hidden): `);
  return new Promise((resolve, reject) => {
    const stdin = process.stdin;
    let secret = "";
    let tooLarge = false;
    const cleanup = () => {
      stdin.removeListener("data", onData);
      process.removeListener("SIGINT", onSigint);
      try {
        stdin.setRawMode(false);
      } catch {
        // Raw mode restore is best effort.
      }
      try {
        stdin.pause();
      } catch {
        // Pause is best effort.
      }
    };
    const finish = (action) => {
      cleanup();
      process.stderr.write("\n");
      action();
    };
    const onSigint = () => {
      cleanup();
      process.stderr.write("\n");
      process.exit(130);
    };
    const onData = (chunk) => {
      const text = typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
      for (const ch of text) {
        if (ch === "\u0003") {
          finish(() => process.exit(130));
          return;
        }
        if (ch === "\r" || ch === "\n") {
          finish(() => resolve({ secret, tooLarge }));
          return;
        }
        if (ch === "\u007f" || ch === "\b") {
          if (secret.length > 0) secret = Array.from(secret).slice(0, -1).join("");
          continue;
        }
        if (ch === "\u0004") {
          if (secret.length > 0) {
            finish(() => resolve({ secret, tooLarge }));
            return;
          }
          continue;
        }
        if (Buffer.byteLength(secret + ch, "utf8") > MAX_INTERACTIVE_BYTES) {
          tooLarge = true;
          continue;
        }
        secret += ch;
      }
    };
    try {
      stdin.setEncoding("utf8");
      stdin.setRawMode(true);
      stdin.resume();
      stdin.on("data", onData);
      process.once("SIGINT", onSigint);
    } catch {
      cleanup();
      reject(new CliError("Could not read the secret from the terminal."));
    }
  });
}

function findExecutable(name) {
  const pathValue = process.env.PATH ?? "";
  for (const dir of pathValue.split(path.delimiter)) {
    if (dir.length === 0) continue;
    const candidate = path.join(dir, name);
    try {
      accessSync(candidate, fsConstants.X_OK);
      return candidate;
    } catch {
      // Keep looking.
    }
  }
  return null;
}

function writeFileSecret(name, secret, force) {
  const home =
    typeof process.env.HOME === "string" && process.env.HOME.length > 0
      ? process.env.HOME
      : homedir();
  const configHome =
    typeof process.env.XDG_CONFIG_HOME === "string" && process.env.XDG_CONFIG_HOME.trim().length > 0
      ? process.env.XDG_CONFIG_HOME
      : path.join(home, ".config");
  const dir = path.resolve(configHome, "opencode-bot", "secrets");
  const target = path.join(dir, name);
  if (path.dirname(target) !== dir) throw new CliError("Invalid secret name.");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    chmodSync(dir, 0o700);
  } catch {
    // Directory mode repair is best effort.
  }
  let exists = false;
  try {
    lstatSync(target);
    exists = true;
  } catch (error) {
    if (!error || error.code !== "ENOENT") {
      throw new CliError("Could not inspect the existing secret file.");
    }
  }
  if (exists && !force) {
    throw new CliError(`Refusing to overwrite existing secret file ${target}; pass --force to replace it.`);
  }
  const temp = path.join(dir, `.${name}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`);
  let fd;
  try {
    fd = openSync(
      temp,
      fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL,
      0o600,
    );
    writeSync(fd, secret, null, "utf8");
    try {
      fchmodSync(fd, 0o600);
    } catch {
      // fchmod is best effort; the file was created with 0600.
    }
    closeSync(fd);
    fd = undefined;
    renameSync(temp, target);
    try {
      chmodSync(target, 0o600);
    } catch {
      // chmod is best effort; the temp file was created with 0600.
    }
  } catch {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        // Ignore close failure during cleanup.
      }
    }
    try {
      unlinkSync(temp);
    } catch {
      // Ignore cleanup failure.
    }
    throw new CliError(`Could not write secret file ${target}.`);
  }
  return target;
}

function storeKeyringSecret(secretToolPath, name, secret) {
  return new Promise((resolve, reject) => {
    const args = [
      "store",
      "--label",
      `opencode-bot vault ${name}`,
      "service",
      KEYRING_SERVICE,
      "username",
      name,
    ];
    const child = spawn(secretToolPath, args, { stdio: ["pipe", "ignore", "pipe"] });
    let stderr = "";
    let settled = false;
    let timer;
    const clearTimer = () => {
      if (timer !== undefined) clearTimeout(timer);
    };
    const finish = (error) => {
      if (settled) return;
      settled = true;
      clearTimer();
      if (error) reject(error);
      else resolve();
    };
    timer = setTimeout(() => {
      try {
        child.kill("SIGTERM");
      } catch {
        // Kill is best effort.
      }
      finish(new CliError("secret-tool timed out."));
    }, KEYRING_TIMEOUT_MS);
    try {
      timer.unref?.();
    } catch {
      // unref is optional.
    }
    child.stderr.on("data", (chunk) => {
      if (stderr.length < 4096) stderr += String(chunk);
    });
    child.on("error", (error) => {
      if (error && error.code === "ENOENT") {
        finish(new CliError("secret-tool was not found."));
      } else {
        finish(new CliError("Could not run secret-tool."));
      }
    });
    child.on("close", (code) => {
      if (code === 0) {
        finish(null);
        return;
      }
      const sanitizedStderr = stderr.split(secret).join("[redacted]");
      const detail = sanitizedStderr.trim().slice(0, 200);
      finish(
        new CliError(
          detail
            ? `secret-tool failed to store the secret: ${detail}`
            : "secret-tool failed to store the secret.",
        ),
      );
    });
    child.stdin.on("error", () => {
      // The close/error handlers above report the failure without the secret.
    });
    try {
      child.stdin.end(secret);
    } catch {
      finish(new CliError("Could not send the secret to secret-tool."));
    }
  });
}

function printSuccess(name, source) {
  process.stdout.write(`${source}\n`);
  process.stdout.write(
    `Add it to the local vault:\n  /bot vault add ${name} bearer https://api.example.com ${source}\n`,
  );
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    process.stdout.write(`${USAGE}\n`);
    return;
  }
  if (!options.name) throw new CliError("Missing <name>.\n\n" + USAGE);
  if (!NAME_PATTERN.test(options.name) || options.name === "." || options.name === "..") {
    throw new CliError("Name must match [A-Za-z0-9._-]{1,64} and must not be '.' or '..'.");
  }

  let secret;
  if (options.fromStdin) {
    secret = await readStdinSecret();
  } else {
    const result = await promptHiddenSecret(options.name);
    if (result.tooLarge) throw new CliError(`Secret must be ${MAX_SECRET_BYTES} UTF-8 bytes or fewer.`);
    secret = result.secret;
  }
  validateSecret(secret);

  const secretToolPath = findExecutable("secret-tool");
  let mode = options.mode;
  if (mode === "auto") {
    mode = process.platform === "linux" && secretToolPath ? "keyring" : "file";
  }
  if (mode === "keyring") {
    if (process.platform !== "linux") {
      throw new CliError("keyring mode is only supported on Linux (secret-tool); use --mode file.");
    }
    if (!secretToolPath) {
      throw new CliError("secret-tool was not found in PATH; use --mode file or install libsecret-tools.");
    }
    await storeKeyringSecret(secretToolPath, options.name, secret);
    printSuccess(options.name, `keyring:${options.name}`);
    return;
  }
  const target = writeFileSecret(options.name, secret, options.force);
  printSuccess(options.name, `file:${target}`);
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`Error: ${message}\n`);
  process.exitCode = 1;
});
