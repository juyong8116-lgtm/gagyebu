#!/usr/bin/env node
/*
 * HTML → PPT 변환기 — 완성한 HTML의 페이지를 한 장씩 잘라(이미지) PowerPoint 슬라이드에 붙인다.
 *
 *   node html_to_pptx.js <결과.html> [--out 결과.pptx] [--lang ko|en|ja|zh|vi|all]
 *
 * - 슬라이드 크기는 페이지와 같다: PPT 16:9 → 13.333×7.5in, 보고서 A4 → 8.27×11.69in (세로)
 * - 페이지는 2배 해상도 PNG로 잘라 슬라이드를 꽉 채운다. 등장 효과는 끝난 최종 모습으로 찍는다.
 * - 슬라이드마다 그림 설명(대체 텍스트)에 페이지 제목, 발표자 노트에 페이지의 글 전체를 넣는다
 *   (PPT 안에서도 내용을 검색·복사할 수 있게).
 * - --lang 을 주지 않으면 기본 언어(한국어)로 만든다. all 이면 언어마다 파일을 따로 만든다(결과-en.pptx …).
 * 필요한 것: playwright, pptxgenjs (없으면 npm install pptxgenjs)
 */
const path = require("path");
const fs = require("fs");
const load = (name) => {
  try { return require(require.resolve(name, { paths: [process.cwd(), __dirname] })); }
  catch { console.error(`${name} 가 필요합니다: npm install ${name}`); process.exit(2); }
};
const { chromium } = load("playwright");
const PptxGenJS = load("pptxgenjs");

const args = process.argv.slice(2);
const opt = (n) => { const i = args.indexOf(n); return i > -1 ? args[i + 1] : null; };
const file = args.find((a, i) => !a.startsWith("--") && !["--out", "--lang"].includes(args[i - 1]));
if (!file) { console.error("사용법: node html_to_pptx.js <file.html> [--out out.pptx] [--lang ko|en|ja|zh|vi|all]"); process.exit(2); }
const out0 = opt("--out") || file.replace(/\.html?$/i, "") + ".pptx";
const langArg = opt("--lang") || "ko";

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1600, height: 1200 }, deviceScaleFactor: 2, reducedMotion: "reduce" });
  await page.goto("file://" + path.resolve(file));
  await page.evaluate(() => document.fonts && document.fonts.ready);
  await page.addStyleTag({ content: ".toolbar { display: none !important; }" });
  const langs = await page.evaluate(() => (document.documentElement.getAttribute("data-langs") || "ko").trim().split(/\s+/));
  const todo = langArg === "all" ? langs : [langArg];
  if (todo.some((l) => !langs.includes(l))) { console.error(`이 문서의 언어는 ${langs.join(" ")} 입니다`); process.exit(2); }

  for (const lang of todo) {
    await page.evaluate((l) => window.setLang && window.setLang(l), lang);
    await page.evaluate(() => document.fonts && document.fonts.ready);
    await page.evaluate(() => document.querySelector(".deck").style.setProperty("--scale", "1"));
    const info = await page.evaluate(() => ({
      title: document.title,
      pages: [...document.querySelectorAll(".page")].map((p) => ({
        w: p.offsetWidth, h: p.offsetHeight,
        head: ((p.querySelector("h1, h2, .cover-title") || {}).innerText || "").replace(/\s+/g, " ").trim(),
        text: p.innerText.replace(/\n{3,}/g, "\n\n").trim(),
      })),
    }));
    if (!info.pages.length) { console.error("페이지(.page)가 없습니다"); process.exit(1); }
    const els = await page.$$(".page");
    const shots = [];
    for (const el of els) shots.push((await el.screenshot({ type: "png" })).toString("base64"));

    const pres = new PptxGenJS();
    const { w, h } = info.pages[0];
    const slide = w > h;
    const W = slide ? 13.333 : 8.268, H = slide ? 7.5 : 11.693; // 16:9 와이드 / A4 세로 (인치)
    pres.defineLayout({ name: slide ? "WIDE_16x9" : "A4_PORTRAIT", width: W, height: H });
    pres.layout = slide ? "WIDE_16x9" : "A4_PORTRAIT";
    pres.title = info.title;
    pres.lang = { ko: "ko-KR", en: "en-US", ja: "ja-JP", zh: "zh-CN", vi: "vi-VN" }[lang] || "ko-KR";
    info.pages.forEach((p, i) => {
      const s = pres.addSlide();
      s.background = { color: "FFFFFF" };
      s.addImage({ data: "image/png;base64," + shots[i], x: 0, y: 0, w: W, h: H, altText: p.head || `${info.title} ${i + 1}` });
      s.addNotes(p.text);
    });
    const outFile = todo.length > 1 && lang !== "ko" ? out0.replace(/\.pptx$/i, `-${lang}.pptx`) : out0;
    // 폴더 항목이 없는 zip으로 다시 묶는다 (폴더 항목이 있으면 일부 클라우드 서비스에서 열리지 않는다)
    const JSZip = require(require.resolve("jszip", { paths: [path.dirname(require.resolve("pptxgenjs", { paths: [process.cwd(), __dirname] }))] }));
    const src = await JSZip.loadAsync(await pres.write({ outputType: "nodebuffer" }));
    const clean = new JSZip();
    for (const [name, f] of Object.entries(src.files)) {
      if (!f.dir) clean.file(name, await f.async("nodebuffer"), { createFolders: false, date: f.date });
    }
    fs.writeFileSync(outFile, await clean.generateAsync({ type: "nodebuffer", compression: "DEFLATE" }));
    console.log(`${outFile} · ${slide ? "16:9" : "A4 세로"} · ${info.pages.length}장 · ${lang}`);
  }
  await browser.close();
})();
