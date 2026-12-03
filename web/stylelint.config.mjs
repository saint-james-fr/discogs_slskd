/** Pages, features and primitives use design tokens only; raw values live in src/shared/ui/tokens.css.
 * Layout dimensions (width, height, position offsets) stay open: they belong to the component that lays out. */
const tokenOnly = [
  "/color$/",
  "fill",
  "stroke",
  "stroke-width",
  "font",
  "font-family",
  "font-size",
  "font-weight",
  "line-height",
  "letter-spacing",
  "border-radius",
  "/^border(-(top|right|bottom|left|block|inline)(-(start|end))?)?-width$/",
  "/^outline-(width|offset)$/",
  "box-shadow",
  "backdrop-filter",
  "opacity",
  "z-index",
  "/^gap$/",
  "/^row-gap$/",
  "/^column-gap$/",
  "/^margin/",
  "/^padding/",
  "transition-duration",
  "transition-timing-function",
  "animation-duration",
  "animation-timing-function",
];

export default {
  extends: ["stylelint-config-standard", "stylelint-config-html/vue"],
  plugins: ["stylelint-declaration-strict-value"],
  rules: {
    "scale-unlimited/declaration-strict-value": [
      tokenOnly,
      {
        ignoreValues: [
          "inherit",
          "initial",
          "unset",
          "currentcolor",
          "transparent",
          "none",
          "0",
          "auto",
          "1",
        ],
        expandShorthand: true,
        recurseLonghand: true,
        disableFix: true,
      },
    ],
    // Vue's scoped deep selectors are written `:deep(...)`; the standard rule does not know them.
    "selector-pseudo-class-no-unknown": [true, { ignorePseudoClasses: ["deep", "global", "slotted"] }],
    // Tailwind's CSS-first directives are the design system, not unknown at-rules.
    "at-rule-no-unknown": [
      true,
      { ignoreAtRules: ["theme", "utility", "custom-variant", "variant", "apply", "source", "reference"] },
    ],
    "color-no-hex": true,
    "color-named": "never",
    "function-disallowed-list": [
      "rgb",
      "rgba",
      "hsl",
      "hsla",
      "hwb",
      "lab",
      "lch",
      "oklab",
      "oklch",
      "color",
      "color-mix",
      "light-dark",
    ],
  },
  overrides: [
    {
      files: ["src/shared/ui/tokens.css"],
      rules: {
        "scale-unlimited/declaration-strict-value": null,
        "color-no-hex": null,
        "function-disallowed-list": null,
        "custom-property-empty-line-before": null,
        "custom-property-pattern": null,
        "import-notation": null,
        "value-keyword-case": null,
      },
    },
  ],
};
