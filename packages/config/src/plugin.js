// SYSTEM DNA design and security lint rules (spec section 13.1).
// Plain ESM JavaScript on purpose: the lint toolchain must not depend on a build step.

/**
 * Emoji presentation characters, or any pictograph forced into emoji presentation (U+FE0F).
 * Text-presentation symbols such as the copyright sign or a plain check mark are not flagged.
 */
const EMOJI = /\p{Emoji_Presentation}|\p{Extended_Pictographic}️/u;

const RAW_COLOR = /#[0-9a-fA-F]{3,8}\b|\b(?:rgb|rgba|hsl|hsla|hwb|lab|lch|oklab|oklch)\s*\(/;

const FORBIDDEN_RADIUS_CLASS = /(?:^|[\s"'`:])rounded(?:-[a-z]{1,2})?-(?:lg|xl|2xl|3xl|full)(?=$|[\s"'`])/;
const ARBITRARY_RADIUS_CLASS = /rounded(?:-[a-z]{1,2})?-\[(\d+(?:\.\d+)?)(px|rem|em)\]/g;
const CSS_RADIUS = /border-radius\s*:\s*(\d+(?:\.\d+)?)(px|rem|em)/g;

const MAX_RADIUS_PX = 6;

function toPx(value, unit) {
  const n = Number(value);
  return unit === "px" ? n : n * 16;
}

function textNodes(context, visit) {
  return {
    Literal(node) {
      if (typeof node.value === "string") visit(node, node.value);
    },
    TemplateElement(node) {
      visit(node, node.value.cooked ?? node.value.raw);
    },
    JSXText(node) {
      visit(node, node.value);
    },
  };
}

const noEmoji = {
  meta: {
    type: "problem",
    docs: { description: "Disallow emoji anywhere in source and copy." },
    schema: [],
    messages: { emoji: "Emoji are not allowed. Use a Lucide icon through <Icon /> or plain text." },
  },
  create(context) {
    return {
      Program(node) {
        const text = context.sourceCode.getText();
        const match = EMOJI.exec(text);
        if (match) {
          const loc = context.sourceCode.getLocFromIndex(match.index);
          context.report({ node, loc, messageId: "emoji" });
        }
      },
    };
  },
};

const noRawColor = {
  meta: {
    type: "problem",
    docs: { description: "Disallow raw color values. Use design tokens." },
    schema: [],
    messages: { rawColor: "Raw color value found. Use a token from @system-dna/design-tokens." },
  },
  create(context) {
    return textNodes(context, (node, text) => {
      if (RAW_COLOR.test(text)) context.report({ node, messageId: "rawColor" });
    });
  },
};

const noLargeRadius = {
  meta: {
    type: "problem",
    docs: { description: `Disallow border radius above ${MAX_RADIUS_PX}px.` },
    schema: [],
    messages: {
      radius: `Border radius above ${MAX_RADIUS_PX}px is not part of the Instrument design system.`,
    },
  },
  create(context) {
    return textNodes(context, (node, text) => {
      let bad = FORBIDDEN_RADIUS_CLASS.test(text);
      for (const re of [ARBITRARY_RADIUS_CLASS, CSS_RADIUS]) {
        re.lastIndex = 0;
        for (const m of text.matchAll(re)) {
          if (toPx(m[1], m[2]) > MAX_RADIUS_PX) bad = true;
        }
      }
      if (bad) context.report({ node, messageId: "radius" });
    });
  },
};

/**
 * Spacing steps from the design tokens, in Tailwind units (1 unit = 4px): 2, 4, 8, 12, 16, 24, 32 and
 * 48px, plus 0 and the 1px hairline used for divider gaps. Anything else is off the scale.
 */
export const SPACING_UNITS = new Set(["0", "px", "0.5", "1", "2", "3", "4", "6", "8", "12"]);
const SPACING_PX = new Set([0, 1, 2, 4, 8, 12, 16, 24, 32, 48]);
const SPACING_CLASS =
  /(?:^|[\s:])-?(?:p[xytrblse]?|m[xytrblse]?|gap(?:-[xy])?|space-[xy])-(\[[^\]\s]+\]|\d+(?:\.\d+)?|px)(?=$|[\s"'`])/g;
const CSS_SPACING = /(?:padding|margin|gap)[a-z-]*\s*:\s*(\d+(?:\.\d+)?)px/g;

const noOffScaleSpacing = {
  meta: {
    type: "problem",
    docs: { description: "Disallow spacing utilities and CSS lengths that are not on the spacing scale." },
    schema: [],
    messages: {
      offScale: "Spacing value is not on the scale (2, 4, 8, 12, 16, 24, 32, 48px). Use a scale step or a layout primitive.",
    },
  },
  create(context) {
    return textNodes(context, (node, text) => {
      let bad = false;
      SPACING_CLASS.lastIndex = 0;
      for (const m of text.matchAll(SPACING_CLASS)) {
        if (!SPACING_UNITS.has(m[1])) bad = true;
      }
      CSS_SPACING.lastIndex = 0;
      for (const m of text.matchAll(CSS_SPACING)) {
        if (!SPACING_PX.has(Number(m[1]))) bad = true;
      }
      if (bad) context.report({ node, messageId: "offScale" });
    });
  },
};

export default {
  meta: { name: "@system-dna/config", version: "0.0.0" },
  rules: {
    "no-emoji": noEmoji,
    "no-raw-color": noRawColor,
    "no-large-radius": noLargeRadius,
    "no-off-scale-spacing": noOffScaleSpacing,
  },
};
