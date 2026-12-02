import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

const REPO_ROOT = path.resolve(__dirname, "..");
const SRC_DIR = path.join(REPO_ROOT, "src");

const NATIVE_CONTROLS = new Set(["input", "select", "textarea"]);

function walkTsxFiles(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkTsxFiles(full, out);
    else if (entry.isFile() && full.endsWith(".tsx")) out.push(full);
  }
  return out;
}

function getTagName(node: ts.JsxElement | ts.JsxSelfClosingElement, sf: ts.SourceFile): string {
  const tag = ts.isJsxElement(node) ? node.openingElement.tagName : node.tagName;
  return tag.getText(sf);
}

function getAttrs(node: ts.JsxElement | ts.JsxSelfClosingElement): ts.JsxAttributes {
  return ts.isJsxElement(node) ? node.openingElement.attributes : node.attributes;
}

function getAttr(attrs: ts.JsxAttributes, name: string): ts.JsxAttribute | null {
  for (const prop of attrs.properties) {
    if (ts.isJsxAttribute(prop) && prop.name && ts.isIdentifier(prop.name) && prop.name.text === name) return prop;
  }
  return null;
}

function attrExprNorm(attr: ts.JsxAttribute | null, sf: ts.SourceFile): string {
  if (!attr || !attr.initializer) return "";
  if (ts.isStringLiteral(attr.initializer)) return attr.initializer.text;
  if (ts.isJsxExpression(attr.initializer) && attr.initializer.expression) {
    return attr.initializer.expression.getText(sf).replace(/\s+/g, "");
  }
  return attr.initializer.getText(sf);
}

function hasNativeDescendant(node: ts.JsxElement | ts.JsxSelfClosingElement, sf: ts.SourceFile): boolean {
  let found = false;
  function visit(n: ts.Node) {
    if (found) return;
    if (ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n)) {
      if (NATIVE_CONTROLS.has(getTagName(n, sf))) {
        found = true;
        return;
      }
    }
    ts.forEachChild(n, visit);
  }
  if (ts.isJsxElement(node)) {
    for (const ch of node.children) visit(ch);
  }
  return found;
}

test("all TSX form controls have id, name, and associated <label> or aria-label", () => {
  const files = walkTsxFiles(SRC_DIR).sort();
  assert.ok(files.length > 0, "Expected TSX files in src/");

  const missingId: string[] = [];
  const missingName: string[] = [];
  const staticIdInMap: string[] = [];
  const unassociatedLabel: string[] = [];
  const danglingHtmlFor: string[] = [];
  const missingAriaLabel: string[] = [];
  const nestedLabel: string[] = [];

  for (const file of files) {
    const rel = path.relative(REPO_ROOT, file);
    const code = fs.readFileSync(file, "utf8");
    const sf = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

    const allIdsInFile = new Set<string>();
    const labelsWithFor: Array<{ node: ts.JsxElement | ts.JsxSelfClosingElement; target: string }> = [];

    function collect(n: ts.Node) {
      if (ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n)) {
        const tag = getTagName(n, sf);
        const attrs = getAttrs(n);
        const idAttr = getAttr(attrs, "id");
        if (idAttr) allIdsInFile.add(attrExprNorm(idAttr, sf));
        if (tag === "label") {
          const hf = getAttr(attrs, "htmlFor");
          if (hf) labelsWithFor.push({ node: n, target: attrExprNorm(hf, sf) });
        }
      }
      ts.forEachChild(n, collect);
    }
    collect(sf);

    for (const lf of labelsWithFor) {
      if (!allIdsInFile.has(lf.target)) {
        const line = sf.getLineAndCharacterOfPosition(lf.node.getStart(sf)).line + 1;
        danglingHtmlFor.push(`${rel}:${line} htmlFor=${lf.target}`);
      }
    }

    function check(n: ts.Node, insideLabel: boolean, inMap: boolean) {
      let nextInMap = inMap;
      if (
        ts.isCallExpression(n) &&
        ts.isPropertyAccessExpression(n.expression) &&
        (n.expression.name.text === "map" || n.expression.name.text === "flatMap")
      ) {
        nextInMap = true;
      }

      let nextInsideLabel = insideLabel;
      if (ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n)) {
        const tag = getTagName(n, sf);
        const attrs = getAttrs(n);
        const line = sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;

        if (NATIVE_CONTROLS.has(tag)) {
          const idAttr = getAttr(attrs, "id");
          const nameAttr = getAttr(attrs, "name");
          const ariaLabelAttr = getAttr(attrs, "aria-label");
          const ariaLabelledByAttr = getAttr(attrs, "aria-labelledby");

          if (!idAttr) missingId.push(`${rel}:${line} <${tag}>`);
          if (!nameAttr) missingName.push(`${rel}:${line} <${tag}>`);
          if (inMap && idAttr?.initializer && ts.isStringLiteral(idAttr.initializer)) {
            staticIdInMap.push(`${rel}:${line} <${tag}> id=${idAttr.initializer.text}`);
          }

          const idNorm = idAttr ? attrExprNorm(idAttr, sf) : "";
          const targetedByFor = labelsWithFor.some((l) => l.target === idNorm);
          if (!insideLabel && !targetedByFor && !ariaLabelAttr && !ariaLabelledByAttr) {
            missingAriaLabel.push(`${rel}:${line} <${tag}>`);
          }
        } else if (tag === "label") {
          if (insideLabel) nestedLabel.push(`${rel}:${line}`);
          const hf = getAttr(attrs, "htmlFor");
          if (!hf && !hasNativeDescendant(n, sf)) {
            unassociatedLabel.push(`${rel}:${line}`);
          }
          nextInsideLabel = true;
        }
      }
      ts.forEachChild(n, (c) => check(c, nextInsideLabel, nextInMap));
    }
    check(sf, false, false);
  }

  assert.deepEqual(missingId, [], `Controls missing id: ${missingId.join(", ")}`);
  assert.deepEqual(missingName, [], `Controls missing name: ${missingName.join(", ")}`);
  assert.deepEqual(staticIdInMap, [], `Static id inside .map(): ${staticIdInMap.join(", ")}`);
  assert.deepEqual(unassociatedLabel, [], `Unassociated <label> elements: ${unassociatedLabel.join(", ")}`);
  assert.deepEqual(danglingHtmlFor, [], `Dangling <label htmlFor>: ${danglingHtmlFor.join(", ")}`);
  assert.deepEqual(nestedLabel, [], `Nested <label> elements: ${nestedLabel.join(", ")}`);
  assert.deepEqual(missingAriaLabel, [], `Unlabeled controls missing aria-label: ${missingAriaLabel.join(", ")}`);
});

test("critical quick-jump, auth, and copilot element IDs remain intact", () => {
  const checks: Array<{ file: string; id: string }> = [
    { file: "src/components/tabs/SalesTab.tsx", id: "saleCustomerInput" },
    { file: "src/components/tabs/TreasuryTab.tsx", id: "instAmountInput" },
    { file: "src/components/tabs/ExpensesTab.tsx", id: "expSubTypeInput" },
    { file: "src/components/tabs/WorkersTab.tsx", id: "wrkNameInput" },
    { file: "src/components/LoginView.tsx", id: "loginIdentifierInput" },
    { file: "src/components/LoginView.tsx", id: "loginPasswordInput" },
    { file: "src/components/ForcePasswordChangeModal.tsx", id: "forceCurrentPass" },
    { file: "src/components/ForcePasswordChangeModal.tsx", id: "forceNewPass" },
    { file: "src/components/ForcePasswordChangeModal.tsx", id: "forceConfirmPass" },
    { file: "src/components/UasAiCopilot.tsx", id: "uas-copilot-pane-select" },
  ];
  for (const c of checks) {
    const src = fs.readFileSync(path.join(REPO_ROOT, c.file), "utf8");
    assert.ok(src.includes(`id="${c.id}"`), `Expected id="${c.id}" in ${c.file}`);
  }
});

test("public/downloads/version.json manifest exists and is tracked in .gitignore", () => {
  const versionPath = path.join(REPO_ROOT, "public", "downloads", "version.json");
  assert.ok(fs.existsSync(versionPath), "Expected public/downloads/version.json to exist");

  const parsed = JSON.parse(fs.readFileSync(versionPath, "utf8")) as {
    version?: string;
    fileName?: string;
    downloadUrl?: string;
  };
  assert.ok(typeof parsed.version === "string" && parsed.version.length > 0);
  assert.ok(typeof parsed.fileName === "string" && parsed.fileName.endsWith(".apk"));
  assert.ok(typeof parsed.downloadUrl === "string" && parsed.downloadUrl.startsWith("/downloads/"));

  const gitignore = fs.readFileSync(path.join(REPO_ROOT, ".gitignore"), "utf8");
  assert.ok(gitignore.includes("!public/downloads/version.json"), "Expected .gitignore to allow public/downloads/version.json");

  const mobileTab = fs.readFileSync(path.join(REPO_ROOT, "src/components/tabs/MobileTab.tsx"), "utf8");
  assert.ok(mobileTab.includes("/api/public/downloads"), "Expected MobileTab to query /api/public/downloads first");
  assert.ok(!mobileTab.includes("في المزارع عبر"), "MobileTab PWA description should scope agriculture terms to isHarvest");
});
