import fs from "node:fs";
import path from "node:path";

const workflowPath = path.resolve(".github/workflows/release-zip.yml");

function fail(message) {
  console.error(message);
  process.exit(1);
}

if (!fs.existsSync(workflowPath)) {
  fail(`Release lint failed: workflow file not found at ${workflowPath}`);
}

const content = fs.readFileSync(workflowPath, "utf8");
const lines = content.split(/\r?\n/);
const errors = [];

function hasReleaseDescription(workflowText) {
  const hasReleaseAction = /uses:\s*softprops\/action-gh-release@/m.test(workflowText);
  if (!hasReleaseAction) {
    return false;
  }

  return (
    /\bbody_path\s*:\s*\S+/m.test(workflowText) ||
    /\bbody\s*:\s*\S+/m.test(workflowText) ||
    /\bgenerate_release_notes\s*:\s*true\b/m.test(workflowText)
  );
}

function hasMainJsAttestation(workflowText) {
  const hasAttestationAction = /uses:\s*actions\/attest-build-provenance@/m.test(workflowText);
  if (!hasAttestationAction) {
    return false;
  }

  const hasMainJsSubject =
    /\bsubject-path\s*:\s*main\.js\b/m.test(workflowText) ||
    /\bsubject-path\s*:\s*\|[\s\S]*?\bmain\.js\b/m.test(workflowText) ||
    /\bsubject-paths\s*:\s*\|[\s\S]*?\bmain\.js\b/m.test(workflowText);

  return hasMainJsSubject;
}

function getReleaseFiles(workflowLines) {
  const releaseStepIndex = workflowLines.findIndex((line) =>
    /uses:\s*softprops\/action-gh-release@/.test(line)
  );

  if (releaseStepIndex === -1) {
    return [];
  }

  let filesIndex = -1;
  for (let i = releaseStepIndex; i < workflowLines.length; i += 1) {
    if (/^\s*-\s+name:/.test(workflowLines[i]) && i > releaseStepIndex) {
      break;
    }
    if (/^\s*files\s*:/.test(workflowLines[i])) {
      filesIndex = i;
      break;
    }
  }

  if (filesIndex === -1) {
    return [];
  }

  const filesLine = workflowLines[filesIndex];
  const filesIndent = filesLine.match(/^\s*/)?.[0].length ?? 0;
  const inlineValue = filesLine.split(":").slice(1).join(":").trim();

  if (inlineValue && inlineValue !== "|") {
    return [inlineValue.replace(/^['\"]|['\"]$/g, "")];
  }

  const items = [];
  for (let i = filesIndex + 1; i < workflowLines.length; i += 1) {
    const line = workflowLines[i];
    const indent = line.match(/^\s*/)?.[0].length ?? 0;
    if (indent <= filesIndent) {
      break;
    }

    const value = line.trim();
    if (value.length > 0) {
      items.push(value);
    }
  }

  return items;
}

if (!hasReleaseDescription(content)) {
  errors.push(
    "Missing release description: set one of body, body_path, or generate_release_notes: true in the action-gh-release step."
  );
}

if (!hasMainJsAttestation(content)) {
  errors.push(
    "Missing GitHub artifact attestation for main.js: add actions/attest-build-provenance with subject-path including main.js."
  );
}

const releaseFiles = getReleaseFiles(lines);
if (releaseFiles.includes("versions.json")) {
  errors.push(
    "Unsupported release asset detected: remove versions.json from action-gh-release files list (Obsidian only downloads main.js, manifest.json, and optional styles.css)."
  );
}

if (errors.length > 0) {
  console.error("Release lint failed:\n");
  for (const error of errors) {
    console.error(`- ${error}`);
  }
  process.exit(1);
}

console.log("Release lint passed.");
