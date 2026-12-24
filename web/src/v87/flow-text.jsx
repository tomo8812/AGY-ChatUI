import React from "react";

// Dimensions are (type size, line box, element), as rendered in the supplied
// answer. Viewport/parent widths from the capture are not authored dimensions.
const textSizes = {xs:[12,16], sm:[14,20], md:[16,26], lg:[18,29], xl:[18,28]};
const titles = {sm:[16,26,"h4"], md:[16,26,"h3"], lg:[18,28,"h2"],
  xl:[20,28,"h1"], "2xl":[24,32,"h1"], "3xl":[48,48,"h2"]};
// Visual size buckets present in CSS, not observed public argument values.
const cssOnlyTextSizes = {"3xs":[9,9],"2xs":[10,12]};
const cssOnlyTitles = {"4xl":[60,60],"5xl":[72,72]};
const cssCaptionSizes = {sm:10,md:12,lg:14};
const weights = {normal:400, medium:500, semibold:600, bold:700};
const inlineTag = {bold:"strong", italic:"em", underline:"u", strikethrough:"del"};
const tones = new Set(["prose","primary","default","secondary","tertiary","info","success","warning","danger","pink"]);
const pick = (map, key, fallback) => Object.hasOwn(map, key) ? map[key] : fallback;

export function FlowText({kind="text", children, size, color, weight, legacyColor,
  italic, underline, lineThrough, tabularNums, maxLines, textAlign, block=false, renderState={}}) {
  // Keep inline decorations in the surrounding line box. Native markup keeps
  // semantics and nesting (in particular a child underline must retain italic).
  if (Object.hasOwn(inlineTag,kind)) {
    const Tag = inlineTag[kind];
    return <Tag data-oi-decoration={kind}>{children}</Tag>;
  }
  const title = kind === "title", caption = kind === "caption", label = kind === "label";
  const text = !title && !caption && !label;
  const effectiveSize = renderState.size ?? (caption ? "lg" : size ?? (label ? "sm" : "md"));
  const [fontSize, line, heading] = title ? pick(cssOnlyTitles,effectiveSize,pick(titles,effectiveSize,titles.md)) :
    caption ? [pick(cssCaptionSizes,effectiveSize,14),null] : pick(cssOnlyTextSizes,effectiveSize,pick(textSizes,effectiveSize,label?textSizes.sm:textSizes.md));
  const Tag = title ? (heading ?? "div") : caption ? "span" : label ? "label" : renderState.inline ? "span" : block ? "div" : "p";
  const tone = color == null ? (label || caption ? "secondary" : "prose") : color;
  const semantic = tones.has(tone);
  const ink = semantic ? "var(--ft-" + (tone==="default"||tone==="primary"?"prose":tone) + ")" : (legacyColor ?? color);
  const metric = title ? "title-"+effectiveSize : caption ? (effectiveSize==="lg" ? "caption" : "caption-"+effectiveSize) : "text-"+effectiveSize;
  const units = (part, px) => "var(--ft-"+metric+"-"+part+","+px+"px)";
  const builtInWeight = title ? 600 : label ? 500 : 400;
  // Keep the old public class names for parent rhythm and existing integrations.
  const prefix = "openui-intelligent-" + kind;
  const variant = text && size == null ? "default" : effectiveSize;
  const classes = [prefix, prefix+"--size-"+variant,weight && prefix+"--weight-"+weight,
    label && "oi-openlang-label"].filter(Boolean).join(" ");
  const clamp = text && typeof maxLines==="number" && Number.isFinite(maxLines) && maxLines>0
    ? Math.round(maxLines) : 0;
  const strong = text && ["3xs","2xs","xs","sm"].includes(effectiveSize) ? 500 : 600;
  return <Tag data-oi-flow={kind} className={classes}
    data-label-size={label ? effectiveSize : undefined} data-label-tone={label ? tone : undefined}
    data-flow-inline={renderState.inline || undefined}
    data-flow-width={renderState.width} data-flow-min-lines={renderState.minLines || undefined}
    data-flow-truncate={renderState.truncate || undefined} data-flow-clamp={clamp>0 || undefined}
    data-flow-whitespace={renderState.whitespace} data-flow-highlight={renderState.highlight}
    data-flow-decoration={renderState.decoration} data-flow-underline={underline || undefined} data-flow-align={text ? textAlign : undefined}
    style={{
      fontSize:units("size",fontSize), lineHeight:caption ? 1.3 : units("line",line),
      fontWeight:pick(weights,weight,text?"var(--ft-body-weight,400)":builtInWeight),
      color:!color && (renderState.inline || renderState.highlight != null) ? "inherit" : ink, fontStyle:italic?"italic":undefined,
      textDecorationLine:[underline&&"underline",lineThrough&&"line-through"].filter(Boolean).join(" ") || undefined,
      fontVariantNumeric:tabularNums?"tabular-nums":undefined,
      "--_openui-intelligent-strong-weight":"var(--ft-"+metric+"-strong,"+strong+")",
      ...(clamp>0 && {display:"-webkit-box",WebkitBoxOrient:"vertical",WebkitLineClamp:clamp,overflow:"hidden",textOverflow:"ellipsis"})
    }}>{children}</Tag>;
}
