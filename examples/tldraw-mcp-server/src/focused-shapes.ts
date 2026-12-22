import { createShapeId, toRichText, type TLShape, type TLShapeId } from "@tldraw/tlschema";
import type { IndexKey } from "@tldraw/utils";
import { PAGE_ID, type Action } from "./canvas-protocol.js";

type Create = Extract<Action, { op: "create" }>;
type Update = Extract<Action, { op: "update" }>;

export function nativeId(id: string): TLShapeId {
  return id.startsWith("shape:") ? id as TLShapeId : createShapeId(id);
}

// Focused shapes use simple IDs and flat text/geometry. These are native,
// current-version tldraw records once they enter the shared document.
export function createFocusedShape(action: Create, index: IndexKey): TLShape {
  const { _type, x, y, shapeId } = action;
  const base = {
    typeName: "shape", id: nativeId(shapeId), parentId: PAGE_ID, index, x, y,
    rotation: 0, opacity: 1, isLocked: false, meta: {},
  } as const;
  const font = {
    color: "black", size: "m", font: "draw", scale: 1, richText: toRichText(""),
  } as const;
  const label = { ...font, labelColor: "black" } as const;
  const align = { align: "middle", verticalAlign: "middle" } as const;

  switch (_type) {
    case "text":
      return patchFocusedShape({
        ...base, type: "text",
        props: { ...font, w: 160, textAlign: "start", autoSize: true },
      }, action);
    case "note":
      return patchFocusedShape({
        ...base, type: "note",
        props: { ...label, ...align, growY: 0, fontSizeAdjustment: 1, url: "", textLastEditedBy: null },
      }, action);
    case "arrow":
      return patchFocusedShape({
        ...base, type: "arrow",
        props: {
          ...label, kind: "arc", elbowMidPoint: 0.5, dash: "draw", fill: "none", bend: 0,
          start: { x: 0, y: 0 }, end: { x: 120, y: 0 }, arrowheadStart: "none",
          arrowheadEnd: "arrow", labelPosition: 0.5,
        },
      }, action);
    default:
      return patchFocusedShape({
        ...base, type: "geo",
        props: {
          ...label, ...align, w: 160, h: 96, geo: _type, dash: "draw", growY: 0,
          url: "", fill: "none", flipX: false, flipY: false,
        },
      }, action);
  }
}

export function patchFocusedShape(shape: TLShape, action: Create | Update): TLShape {
  const { x = shape.x, y = shape.y, text, w, h, color, end } = action;
  const props: Record<string, unknown> = { ...shape.props };
  const patch = {
    richText: text === undefined ? undefined : toRichText(text),
    w, h, color, end,
  };
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    if (!Object.hasOwn(props, key)) throw new Error(`${shape.type} does not support ${key === "richText" ? "text" : key}`);
    props[key] = value;
  }
  if (shape.type === "text" && w !== undefined) props.autoSize = false;
  return { ...shape, x, y, props } as TLShape;
}

export function describeShape(shape: TLShape) {
  const { id, parentId, x, y, rotation, type, props } = shape;
  return {
    shapeId: id.slice(6),
    _type: type === "geo" ? shape.props.geo : type,
    parentId,
    x, y, rotation,
    w: "w" in props ? props.w : undefined,
    h: "h" in props ? props.h : undefined,
    color: "color" in props ? props.color : undefined,
    text: "richText" in props ? plainText(props.richText) : type === "frame" ? shape.props.name : undefined,
    end: type === "arrow" ? shape.props.end : undefined,
  };
}

function plainText(node: { type: string; text?: string; content?: unknown[] }): string {
  if (node.type === "hardBreak") return "\n";
  if (typeof node.text === "string") return node.text;
  if (!Array.isArray(node.content)) return "";
  return node.content.map((child) =>
    child && typeof child === "object" && "type" in child && typeof child.type === "string"
      ? plainText(child as Parameters<typeof plainText>[0])
      : "",
  ).join(node.type === "doc" ? "\n" : "");
}
