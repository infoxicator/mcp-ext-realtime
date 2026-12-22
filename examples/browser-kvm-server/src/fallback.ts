import { matchControls, missingControl, type BrowserEngine } from "./browser-engine.js";
import { requirePoint, VIEWPORT, viewportPoint } from "./protocol.js";

// A dependency-free pixel canvas for the offline form. The encoder reads its PPM frames.
const glyphs: Record<string, string> = {
  A: "ehhvhhh", B: "uhhuhhu", C: "fgggggf", D: "uhhhhhu", E: "vgguggv",
  F: "vgguggg", G: "fggnhhf", H: "hhhvhhh", I: "v44444v", J: "7222iic",
  K: "hikokih", L: "ggggggv", M: "hrllhhh", N: "hpljhhh", O: "ehhhhhe",
  P: "uhhuggg", Q: "ehhhlid", R: "uhhukih", S: "fgge11u", T: "v444444",
  U: "hhhhhhe", V: "hhhhha4", W: "hhhllrh", X: "hha4ahh", Y: "hha4444", Z: "v1248gv",
  "0": "ehjlphe", "1": "4c4444e", "2": "eh1248v", "3": "u11611u", "4": "26aiv22",
  "5": "vggu11u", "6": "egguhhe", "7": "v124888", "8": "ehhehhe", "9": "ehhf11e",
  ":": "0040400", ".": "0000004", "-": "000v000", "/": "112488g", "?": "eh12404",
};

function canvas() {
  const { width, height } = VIEWPORT;
  const header = Buffer.from(`P6\n${width} ${height}\n255\n`);
  const pixels = Buffer.alloc(width * height * 3);
  function rect(x: number, y: number, w: number, h: number, color: number) {
    const row = Buffer.alloc(w * 3);
    const rgb = Buffer.from([color >> 16 & 255, color >> 8 & 255, color & 255]);
    row.fill(rgb);
    for (let i = 0; i < h; i++) row.copy(pixels, ((y + i) * width + x) * 3);
  }
  function text(value: string, x: number, y: number, scale: number, color: number) {
    for (const char of value.toUpperCase()) {
      if (x + 5 * scale >= width) break;
      const glyph = glyphs[char === " " ? "" : char] ?? (char === " " ? "0000000" : glyphs["?"]);
      for (let row = 0; row < 7; row++) {
        const bits = parseInt(glyph[row], 32) || 0;
        for (let column = 0; column < 5; column++) {
          if (bits & (16 >> column)) rect(x + column * scale, y + row * scale, scale, scale, color);
        }
      }
      x += 6 * scale;
    }
  }
  return { rect, text, frame: () => Buffer.concat([header, pixels]) };
}

export function openFallback(startUrl: string, onFrame: (frame: Buffer) => void): BrowserEngine {
  const title = "Fieldwork Studio · Offline room booking";
  const history = [startUrl];
  const rooms = ["Fern Room", "Birch Room", "Meadow Room"];
  let position = 0;
  let focus = -1;
  let name = "";
  let selected = false;
  let room = 0;
  let status = "";

  function render() {
    const view = canvas();
    const ink = 0x172f2a;
    view.rect(0, 0, VIEWPORT.width, VIEWPORT.height, 0xf0eee7);
    view.rect(0, 0, VIEWPORT.width, 64, 0x14332c);
    view.text("Fieldwork Studio", 50, 23, 3, 0xf6f7ed);
    view.text("Book a room", 50, 104, 6, ink);
    view.text("Offline browser playground", 50, 164, 2, ink);
    view.rect(50, 204, 510, 305, 0xfffcf5);
    view.rect(584, 204, 324, 196, 0xfffcf5);
    view.text("Name", 74, 232, 2, ink);
    view.text("Room", 74, 322, 2, ink);
    view.rect(74, 255, 452, 49, focus === 0 ? 0xc5eb8a : 0xe9eee5);
    view.text(name.slice(-35) || "Your name", 90, 272, 2, ink);
    view.rect(74, 345, 452, 49, focus === 1 ? 0xc5eb8a : 0xe9eee5);
    view.text(rooms[room], 90, 362, 2, ink);
    view.rect(74, 410, 208, 43, focus === 2 ? 0xabd867 : 0xc5eb8a);
    view.text("Reserve room", 90, 425, 2, ink);
    view.text(status.slice(0, 47), 74, 476, 2, ink);
    view.text("Room guide", 608, 237, 3, ink);
    view.text("Fern - 2 seats", 608, 286, 2, ink);
    view.text("Birch - 4 seats", 608, 318, 2, ink);
    view.text("Meadow - 8 seats", 608, 350, 2, ink);
    onFrame(view.frame());
  }

  function submit() {
    status = name.trim() ? `${rooms[room]} reserved for ${name.trim()}.` : "Enter your name.";
    if (!name.trim()) focus = 0;
  }

  function reset() {
    focus = -1;
    name = "";
    room = 0;
    status = "";
  }

  const controls = [
    { role: "textbox", name: "Name", x: 300, y: 280 }, { role: "combobox", name: "Room", x: 300, y: 370 },
    { role: "button", name: "Reserve room", x: 178, y: 431 },
  ];

  render();
  return {
    kind: "fallback",
    format: "ppm",
    async input(command) {
      switch (command.type) {
        case "browser:navigate": {
          const url = new URL(command.url);
          const demo = new URL(startUrl);
          if (url.origin !== demo.origin || url.pathname !== demo.pathname || url.username || url.password) {
            throw new Error("Offline renderer supports only the local playground.");
          }
          history.splice(++position, history.length, url.href);
          reset();
          break;
        }
        case "browser:back":
        case "browser:forward": {
          const next = position + (command.type === "browser:back" ? -1 : 1);
          if (!history[next]) throw new Error("No page in that direction.");
          position = next;
          reset();
          break;
        }
        case "browser:reload": reset(); break;
        case "browser:click": {
          if (command.button !== "left") return;
          const { x, y } = viewportPoint(requirePoint(command));
          if (x >= 74 && x <= 526 && y >= 255 && y <= 304) focus = 0;
          else if (x >= 74 && x <= 526 && y >= 345 && y <= 394) {
            if (focus === 1) room = (room + 1) % rooms.length;
            focus = 1;
          } else if (x >= 74 && x <= 282 && y >= 410 && y <= 453) {
            focus = 2;
            submit();
          } else focus = -1;
          break;
        }
        case "browser:type":
          if (focus === 0) name = ((selected ? "" : name) + command.text).slice(0, 80);
          if (command.submit) submit();
          break;
        case "browser:key":
          if (command.key === "Tab") focus = (focus + (command.modifiers & 8 ? focus < 0 ? 3 : 2 : 1)) % 3;
          if (command.key === "Escape") focus = -1;
          if (focus === 0 && command.key === "Backspace") name = Array.from(name).slice(0, -1).join("");
          if (focus === 1 && command.key === "ArrowDown") room = (room + 1) % rooms.length;
          if (focus === 1 && command.key === "ArrowUp") room = (room + rooms.length - 1) % rooms.length;
          if (command.key === "Enter") submit();
          selected = focus === 0 && command.key === "a" && (command.modifiers & 6) > 0;
          break;
        case "browser:move":
        case "browser:scroll": return;
      }
      render();
    },
    async page() {
      return { title, url: history[position], canGoBack: position > 0, canGoForward: position < history.length - 1 };
    },
    async landmarks() {
      return [
        { role: "main", name: "Book a room" }, ...controls,
        ...(status ? [{ role: "status", name: status }] : []),
      ];
    },
    async locate(name, textOnly) {
      const available = textOnly ? controls.slice(0, 1) : controls;
      const [control] = matchControls(available, name, textOnly);
      if (!control) throw missingControl(available, name, textOnly);
      return control;
    },
    async focusedField() { return focus === 0 ? { ...controls[0], secret: false, value: name } : undefined; },
    async text() { return status; },
    async settle() {},
    async close() {},
  };
}
