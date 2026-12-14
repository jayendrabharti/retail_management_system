const { execFileSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");

const development = fs.realpathSync(path.resolve(__dirname, ".."));
const original = fs.realpathSync(path.join(development, "..", "retail_management_system"));
const baselinePath = path.join(development, ".workspace", "feature-workspace-baseline.json");
const env = { ...process.env, GIT_OPTIONAL_LOCKS: "0" };

function git(cwd, ...args) {
  const safeDirectory = `safe.directory=${cwd.split(path.sep).join("/")}`;
  return execFileSync("git", ["-c", safeDirectory, "-c", "core.quotePath=false", ...args], {
    cwd, env, maxBuffer: 32 * 1024 * 1024,
  });
}

function sha(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function gitFiles(...args) {
  return git(original, "ls-files", "-z", ...args).toString("utf8").split("\0").filter(Boolean);
}

function sourcePath(file) {
  const name = path.basename(file);
  return !/^(node_modules|\.next|out|build|coverage|\.vercel)\//.test(file)
    && !/^(next-env\.d\.ts)$|\.tsbuildinfo$/.test(name)
    && (name === ".env.example" || !/^\.env|\.(pem|pfx|key)$/i.test(name));
}

function hashFile(root, file) {
  const absolute = path.join(root, file);
  if (!fs.existsSync(absolute)) return null;
  assert(fs.lstatSync(absolute).isFile(), `Expected regular file: ${file}`);
  return sha(fs.readFileSync(absolute));
}

function snapshot() {
  const text = (...args) => git(original, ...args).toString("utf8").trimEnd();
  const files = [...new Set(gitFiles("--cached", "--others", "--exclude-standard"))]
    .filter(sourcePath).sort();
  const privateConfig = fs.readdirSync(original)
    .filter((name) => /^\.env(?:\.|$)/.test(name) && name !== ".env.example").sort();
  return {
    original,
    development,
    branch: text("branch", "--show-current"),
    commit: text("rev-parse", "HEAD"),
    status: text("status", "--porcelain=v2", "--branch", "--untracked-files=all"),
    staged: text("diff", "--cached", "--name-status", "HEAD"),
    unstaged: text("diff", "--name-status"),
    indexSha256: hashFile(original, ".git/index"),
    stagedDiffSha256: sha(git(original, "diff", "--cached", "--binary", "HEAD")),
    unstagedDiffSha256: sha(git(original, "diff", "--binary")),
    sourceSha256: Object.fromEntries(files.map((file) => [file, hashFile(original, file)])),
    excludedEnvSha256: Object.fromEntries(privateConfig.map((file) => [file, hashFile(original, file)])),
  };
}

const command = process.argv[2];
if (command === "create") {
  assert(!fs.existsSync(baselinePath) && !fs.existsSync(path.join(development, ".git")));
  const baseline = snapshot();
  fs.mkdirSync(path.dirname(baselinePath), { recursive: true });
  fs.writeFileSync(baselinePath, JSON.stringify(baseline, null, 2) + "\n", { flag: "wx" });
  // Keep history and working files independent of the source checkout.
  git(development, "init", "--initial-branch=feature/isolated-preparation");
  git(development, "fetch", original, baseline.commit);
  git(development, "update-ref", "HEAD", baseline.commit);
  git(development, "read-tree", baseline.commit);
  for (const [file, hash] of Object.entries(baseline.sourceSha256)) {
    if (hash === null) continue;
    const destination = path.join(development, file);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.copyFileSync(path.join(original, file), destination, fs.constants.COPYFILE_EXCL);
    assert.equal(hashFile(development, file), hash, file);
  }
  assert.deepEqual(snapshot(), baseline);
  console.log(`Copied and verified ${Object.keys(baseline.sourceSha256).length} source/config paths.`);
} else if (command === "verify") {
  assert(fs.existsSync(baselinePath), "Original checkout baseline is available only in its preparation workspace");
  const baseline = JSON.parse(fs.readFileSync(baselinePath, "utf8"));
  const current = snapshot();
  const differences = Object.keys(baseline).filter((field) => {
    try { assert.deepEqual(current[field], baseline[field]); return false; }
    catch { return true; }
  });
  const paths = new Set([...Object.keys(baseline.sourceSha256), ...Object.keys(current.sourceSha256)]);
  const changedPaths = [...paths].filter((file) => current.sourceSha256[file] !== baseline.sourceSha256[file]);
  console.log(`Original checkout: ${paths.size - changedPaths.length}/${paths.size} source/config hashes match.`);
  if (differences.length) {
    console.error("Original checkout differs from preparation in " + differences.join(", ") + ".");
    if (changedPaths.length) console.error("Changed source/config paths: " + changedPaths.join(", "));
    process.exitCode = 1;
  } else {
    console.log("Original Git and ignored environment fingerprints match.");
  }
} else if (command === "fingerprint") {
  console.log(sha(JSON.stringify(snapshot())));
} else {
  throw new Error("Use create, verify, or fingerprint.");
}
