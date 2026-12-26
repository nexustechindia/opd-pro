"use strict";
// A printout as pictures of its pages and as a PDF. The browser draws the paper itself (an SVG holding the page), so Marathi
// is shaped by the iPhone's own fonts, as on the screen.
const Paper = (() => {
  const SIZES = { a4: [210, 297], a5: [148, 210] };
  const PX = 96 / 25.4;
  const SHARP = 3;  // 288 dots an inch
  const pause = (ms) => new Promise((done) => setTimeout(done, ms));
  const asData = async (address) => {
    const blob = await (await fetch(address)).blob();
    return new Promise((done) => {
      const reader = new FileReader();
      reader.onload = () => done(reader.result);
      reader.readAsDataURL(blob);
    });
  };


  // Where a sheet taller than a page is cut, as the printer would: never through a line of text, a picture or a table row (nor
  // a block that asks to stay whole, unless it is taller than a page), a page break asked for is kept, the paper's own top and
  // bottom margin stay on every page, a table's head and closing rows (thead, tfoot) are repeated on the pages it runs over,
  // and the footer is on every page. Side-by-side columns that run over a page (the daily notes) are cut each on its own, as a
  // printer does. All measures are the sheet's own pixels, from its top. A page is a list of pieces [from, to, where, left, right].
  function cutInto(doc, sheet, box, { width, height, page }) {
    const view = doc.defaultView;
    const here = (rect) => [rect.top - box.top, rect.bottom - box.top];
    const across = (rect) => (rect.left + rect.right) / 2 - box.left;
    const style = view.getComputedStyle(sheet);
    const top = parseFloat(style.paddingTop) || 0, bottom = parseFloat(style.paddingBottom) || 0;
    const soft = [], hard = [], forced = [];   // intervals [from, to, middle of it across]; forced: { cut, resume }
    const keep = (rect, where) => { const [a, b] = here(rect); if (b - a > 0.5 && (where === hard || b - a < page - top - bottom)) where.push([a, b, across(rect)]); };  // a block taller than a page cannot stay whole
    const columns = [];
    for (const one of sheet.querySelectorAll("*")) {
      const look = view.getComputedStyle(one);
      if (look.display === "none") continue;
      const rect = one.getBoundingClientRect();
      const tag = one.tagName;
      if (tag === "IMG" || tag === "svg" || tag === "CANVAS") keep(rect, hard);
      if (tag === "TR" || /avoid/.test(look.breakInside) || /avoid/.test(look.pageBreakInside)) keep(rect, soft);
      if (/^H[1-6]$/.test(tag)) { const [a, b] = here(rect); soft.push([a, b + (parseFloat(look.lineHeight) || 18), across(rect)]); }
      if (/^(page|always|left|right)$/.test(look.breakBefore) || look.pageBreakBefore === "always") {
        const [a] = here(rect);
        forced.push({ cut: a - 1, resume: a + (parseFloat(look.borderTopWidth) || 0) + (parseFloat(look.paddingTop) || 0) });
      }
      if (/^(page|always|left|right)$/.test(look.breakAfter) || look.pageBreakAfter === "always") forced.push({ cut: here(rect)[1], resume: here(rect)[1] });
      if ((look.display === "grid" || look.display === "flex") && rect.height > 60 && one.children.length >= 2 && one.children.length <= 4
          && ![...one.children].some((kid) => Math.abs(kid.getBoundingClientRect().top - rect.top) > 4 + parseFloat(look.paddingTop || 0))
          && !columns.some((kept) => kept.element.contains(one))) {
        const kids = [...one.children].map((kid) => kid.getBoundingClientRect()).sort((x, y) => x.left - y.left);
        if (kids.every((kid, at) => !at || kid.left >= kids[at - 1].right - 1)) {
          const [a, b] = here(rect);
          columns.push({ element: one, top: a, bottom: b, lanes: kids.map((kid, at) => [at ? kid.left - box.left : 0, at < kids.length - 1 ? kids[at + 1].left - box.left : width]) });
        }
      }
    }
    const walker = doc.createTreeWalker(sheet, NodeFilter.SHOW_TEXT);
    const range = doc.createRange();
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.nodeValue.trim()) continue;
      range.selectNodeContents(node);
      for (const rect of range.getClientRects()) {
        const [a, b] = here(rect), gap = (b - a) * 0.1;  // a line's box has a little empty room above and below its ink
        if (b - a > 0.5) hard.push([a + gap, b - gap, across(rect)]);
      }
    }
    const inside = (list, y, lane) => list.some(([a, b, middle]) => y > a + 0.5 && y < b - 0.5 && (!lane || (middle >= lane[0] && middle < lane[1])));
    const frame = sheet.querySelector(".page-frame > tbody > tr > td");
    let end = height - bottom;
    if (frame && frame.children.length) end = Math.max(...[...frame.children].map((one) => here(one.getBoundingClientRect())[1]));
    const footerBox = sheet.querySelector(".sheet-footer");
    const footerAt = footerBox && footerBox.getBoundingClientRect().height ? here(footerBox.getBoundingClientRect()) : null;
    const room = page - bottom - (footerAt ? footerAt[1] - footerAt[0] + 4 : 0);  // the lowest a page's content may go
    const tables = [...sheet.querySelectorAll("table")].filter((one) => !one.classList.contains("page-frame")).map((one) => {
      const rows = (part) => [...(one.tHead && part === "head" ? one.tHead.rows : one.tFoot && part === "foot" ? one.tFoot.rows : [])]
        .filter((row) => part === "head" || row.textContent.trim() || row.querySelector("img"));
      const span = (rows_) => (rows_.length ? [here(rows_[0].getBoundingClientRect())[0], here(rows_[rows_.length - 1].getBoundingClientRect())[1]] : null);
      return { box: here(one.getBoundingClientRect()), head: span(rows("head")), foot: span(rows("foot")) };
    });
    // The best place to cut between `from` and `limit` ("lane": only what stands in that column).
    const choose = (from, limit, lane) => {
      for (const lists of [[soft, hard], [hard]]) {
        const marks = new Set([limit]);
        for (const list of lists) for (const [a, b, middle] of list) {
          if (lane && !(middle >= lane[0] && middle < lane[1])) continue;
          if (a <= limit) marks.add(a);
          if (b <= limit) marks.add(b);
        }
        const found = [...marks].sort((x, y) => y - x).find((y) => y > from + 4 && !lists.some((list) => inside(list, y, lane)));
        if (found) return found;
      }
      return limit;
    };
    const footer = footerAt ? [footerAt[0] - 1, footerAt[1] + 1, page - bottom - (footerAt[1] - footerAt[0]) - 1] : null;
    const pagesMade = [];
    let pos = top, head = null, active = null, guard = 0;
    while (guard++ < 80) {
      const first = !pagesMade.length;
      const margin = top + (head ? head[1] - head[0] : 0);
      let dest = margin, nextHead = null;
      const pieces = [], made = { pieces, margin: top, head, foot: null, footer };
      const piece = (from, to, where, left, right) => {
        if (first && !pieces.length && left === 0) { where -= from; from = 0; } // the first page starts at the sheet's own top edge
        pieces.push([from, to, where, left, right]);
      };
      let done = false;
      while (!done) {
        const room_ = room - dest;
        if (room_ < 8) break;
        if (active) {
          const { at, starts } = active;
          let used = 0, finished = true;
          const cuts = at.lanes.map((lane, number) => {
            const cut = choose(starts[number], starts[number] + room_, lane);
            if (cut < at.bottom - 0.5) finished = false;
            return Math.min(cut, at.bottom);
          });
          cuts.forEach((cut, number) => { piece(starts[number], cut, dest, at.lanes[number][0] ? at.lanes[number][0] : 0, at.lanes[number][1]); used = Math.max(used, cut - starts[number]); });
          if (!finished) { active.starts = cuts; dest = room; break; }
          dest += used;
          pos = at.bottom;
          active = null;
          continue;
        }
        const limit = pos + room_;
        const early = forced.filter((one) => one.cut > pos + 2 && one.cut <= limit + 0.5).sort((x, y) => x.cut - y.cut)[0];
        const next = columns.filter((one) => one.top >= pos - 1 && one.top < limit && one.bottom > limit).sort((x, y) => x.top - y.top)[0];
        if (early && !(next && next.top < early.cut)) { piece(pos, early.cut, dest, 0, width); pos = early.resume; done = true; break; }
        if (next) {
          if (limit - next.top < 60) { piece(pos, next.top, dest, 0, width); pos = next.top; break; }
          piece(pos, next.top, dest, 0, width);
          dest += next.top - pos;
          pos = next.top;
          active = { at: next, starts: next.lanes.map(() => next.top) };
          continue;
        }
        if (end <= limit + 0.5) { piece(pos, Math.min(end + 2, height), dest, 0, width); pos = Infinity; done = true; break; }
        let cut = choose(pos, limit), over = tables.find((one) => cut > one.box[0] + 1 && cut < one.box[1] - 1);
        if (over && over.foot) {
          cut = choose(pos, limit - (over.foot[1] - over.foot[0]));
          over = tables.find((one) => cut > one.box[0] + 1 && cut < one.box[1] - 1);
          if (over && over.foot) made.foot = [over.foot[0], over.foot[1], dest + cut - pos];
        }
        piece(pos, cut, dest, 0, width);
        nextHead = over && over.head ? over.head : null;
        pos = cut;
        break;
      }
      pagesMade.push(made);
      if (pos === Infinity) break;
      head = nextHead;
    }
    return pagesMade;
  }

  async function kept(canvas) {
    const { width, height } = canvas;
    const blob = await new Promise((done) => canvas.toBlob(done, "image/jpeg", 0.92));
    canvas.width = 0;  // gives the memory back at once on an iPhone
    return { bytes: new Uint8Array(await blob.arrayBuffer()), width, height };
  }

  async function pages(address) {
    const frame = document.createElement("iframe");
    frame.style.cssText = "position:fixed;left:-3000px;top:0;width:820px;height:1200px;border:0";
    frame.src = address;
    const opened = new Promise((done, fail) => {
      frame.onload = done;
      setTimeout(() => fail(new Error("The paper did not open.")), 30000);
    });
    document.body.append(frame);
    try {
      await opened;
      const inside = frame.contentDocument;
      await inside.fonts.ready;
      const sheet = inside.querySelector(".sheet");
      if (!sheet) throw new Error("There is no paper here.");
      const size = inside.querySelector('link[href*="print_a4"]') ? "a4" : "a5";
      const box = sheet.getBoundingClientRect();
      const wide = Math.round(SIZES[size][0] * PX), tall = Math.round(SIZES[size][1] * PX);
      const copy = sheet.cloneNode(true);
      const pictures = [...sheet.querySelectorAll("img")], copied = [...copy.querySelectorAll("img")];
      for (let at = 0; at < pictures.length; at += 1) copied[at].setAttribute("src", await asData(pictures[at].src));
      const html = document.implementation.createHTMLDocument("");
      const style = html.createElement("style");
      style.textContent = [...inside.styleSheets].map((one) => [...one.cssRules].map((rule) => rule.cssText).join("\n")).join("\n");
      html.head.append(style);
      for (const { name, value } of inside.body.attributes) html.body.setAttribute(name, value);
      html.body.append(html.importNode(copy, true));
      const text = new XMLSerializer().serializeToString(html.documentElement);
      const width = Math.ceil(box.width), height = Math.ceil(Math.max(box.height, sheet.scrollHeight));
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><foreignObject x="0" y="0" width="100%" height="100%">${text}</foreignObject></svg>`;
      const picture = new Image();
      picture.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
      await picture.decode();
      await pause(60);  // Safari draws an SVG's own pictures a moment after it says it is ready
      const whole = height * wide / width;
      const scale = wide * SHARP / width;
      const plan = whole - 4 <= tall ? null : cutInto(inside, sheet, box, { width, height, page: tall * width / wide });
      const count = plan ? plan.length : 1;
      const made = [];
      for (let at = 0; at < count; at += 1) {
        const canvas = document.createElement("canvas");
        canvas.width = wide * SHARP;
        canvas.height = tall * SHARP;
        const pen = canvas.getContext("2d");
        pen.fillStyle = "#fff";
        pen.fillRect(0, 0, canvas.width, canvas.height);
        if (!plan) pen.drawImage(picture, 0, 0, wide * SHARP, whole * SHARP);
        else {
          // Each piece of the long sheet is put where it belongs on a page of its own, inside the paper's margins.
          const put = (from, to, where, left, right) => {
            if (to <= from) return;
            pen.save();
            pen.beginPath();
            pen.rect(left * scale, where * scale, (right - left) * scale, (to - from) * scale);
            pen.clip();
            pen.drawImage(picture, 0, (where - from) * scale, width * scale, height * scale);
            pen.restore();
          };
          const one = plan[at];
          for (const [from, to, where, left, right] of one.pieces) put(from, to, where, left, right);
          if (one.head) put(one.head[0], one.head[1], one.margin, 0, width);
          if (one.foot) put(one.foot[0], one.foot[1], one.foot[2], 0, width);
          if (one.footer) put(one.footer[0], one.footer[1], one.footer[2], 0, width);
        }
        made.push(await kept(canvas));
      }
      // The same paper before it was cut into pages, in one piece: for a chat, where of a PDF only the first page is seen.
      const uncut = async () => {
        const canvas = document.createElement("canvas");
        canvas.width = wide * SHARP;
        canvas.height = Math.round(whole * SHARP);
        const pen = canvas.getContext("2d");
        pen.fillStyle = "#fff";
        pen.fillRect(0, 0, canvas.width, canvas.height);
        pen.drawImage(picture, 0, 0, canvas.width, canvas.height);
        return kept(canvas);
      };
      return { size, made, uncut, long: whole / PX };  // long: of the uncut paper, in millimetres
    } finally { frame.remove(); }
  }

  function pdf({ size, made }) {
    const [w, h] = SIZES[size].map((mm) => (mm * 72 / 25.4).toFixed(2));
    const parts = [], places = [];
    let at = 0;
    const put = (part) => {
      const bytes = typeof part === "string" ? new TextEncoder().encode(part) : part;
      parts.push(bytes);
      at += bytes.length;
    };
    const object = (number, ...content) => { places[number] = at; put(`${number} 0 obj\n`); content.forEach(put); put("\nendobj\n"); };
    put("%PDF-1.4\n");
    object(1, "<</Type/Catalog/Pages 2 0 R>>");
    object(2, `<</Type/Pages/Count ${made.length}/Kids[${made.map((_one, page) => `${3 + page * 3} 0 R`).join(" ")}]>>`);
    made.forEach((one, page) => {
      const n = 3 + page * 3, draw = `q ${w} 0 0 ${h} 0 0 cm /P Do Q`;
      object(n, `<</Type/Page/Parent 2 0 R/MediaBox[0 0 ${w} ${h}]/Resources<</XObject<</P ${n + 1} 0 R>>>>/Contents ${n + 2} 0 R>>`);
      object(n + 1, `<</Type/XObject/Subtype/Image/Width ${one.width}/Height ${one.height}/ColorSpace/DeviceRGB/BitsPerComponent 8/Filter/DCTDecode/Length ${one.bytes.length}>>stream\n`, one.bytes, "\nendstream");
      object(n + 2, `<</Length ${draw.length}>>stream\n${draw}\nendstream`);
    });
    const table = at;
    put(`xref\n0 ${places.length}\n0000000000 65535 f \n${places.slice(1).map((one) => `${String(one).padStart(10, "0")} 00000 n \n`).join("")}`);
    put(`trailer<</Size ${places.length}/Root 1 0 R>>\nstartxref\n${table}\n%%EOF`);
    return new Blob(parts, { type: "application/pdf" });
  }
  // The lowest row of a page with anything on it. Looked for from the bottom, 64 rows at a time; an empty JPEG is not quite white.
  function lastInk(pen, width, height) {
    for (let from = Math.max(height - 64, 0); ; from = Math.max(from - 64, 0)) {
      const dots = pen.getImageData(0, from, width, 64).data;
      for (let at = dots.length - 4; at >= 0; at -= 4) {
        if (dots[at] < 247 || dots[at + 1] < 247 || dots[at + 2] < 247) return Math.min(from + Math.floor(at / 4 / width), height - 1);
      }
      if (!from) return height - 1;  // an empty page stays as it is
    }
  }
  // One page as a PNG, which is what iOS and Android let an app copy. trimmed: without the empty paper under the last line, because
  // WhatsApp keeps 1600 dots of a photo's longer side: a short prescription on a whole page would be read smaller than it need be.
  async function png(one, trimmed = false) {
    const picture = await createImageBitmap(new Blob([one.bytes], { type: "image/jpeg" }));
    const canvas = document.createElement("canvas");
    canvas.width = one.width;
    canvas.height = one.height;
    const pen = canvas.getContext("2d", { willReadFrequently: trimmed });
    pen.drawImage(picture, 0, 0);
    const needed = trimmed ? lastInk(pen, one.width, one.height) + Math.round(one.width * 0.05) : one.height;
    if (needed < one.height * 0.95) {
      canvas.height = needed;  // which empties it
      pen.drawImage(picture, 0, 0);
    }
    return new Promise((done) => { canvas.toBlob(done, "image/png"); });
  }
  return { pages, pdf, png };
})();
