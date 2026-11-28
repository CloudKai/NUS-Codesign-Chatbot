# Third-party notices for copied component source

The directories and files listed here contain source copied from MIT-licensed
projects. They are maintained in this repository (not consumed as packages), so
the upstream notices are reproduced below as the licences require.

Copied source:

- `src/components/tiptap-ui-primitive/` — toolbar, button, badge, separator,
  spacer, tooltip (TypeScript + SCSS)
- `src/components/tiptap-ui/` — mark-button, heading-button, list-button,
  undo-redo-button and their hooks
- `src/components/tiptap-icons/` — the SVG icons those components import
- `src/hooks/use-tiptap-editor.ts`, `src/hooks/use-menu-navigation.ts`,
  `src/hooks/use-composed-ref.ts`
- `src/lib/tiptap-utils.ts`

Installed from the shadcn registry and copied as source:

- `src/components/ui/dropdown-menu.tsx`, `popover.tsx`, `tooltip.tsx`,
  `separator.tsx`

Local modifications to that copied source are recorded in
`/private/tmp/hermes-codesign-ui-foundation-result.md` and summarised at the end
of this file. No upstream notice was removed or altered.

Runtime dependencies (`@base-ui/react`, `@floating-ui/react`,
`@tiptap/core`, `@tiptap/react`, `@tiptap/pm`, `@tiptap/starter-kit`,
`@tiptap/extension-link`, `clsx`, `cn`) are installed from npm and are not
copied into this repository; each ships its own licence file under
`node_modules`.

## Tiptap UI Components

Source: https://github.com/ueberdosis/tiptap-ui-components
Installed with `npx @tiptap/cli@latest add …` (registry items are described as
MIT-licensed in the official UI Components documentation).

```
MIT License

Copyright (c) 2025 Tiptap

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## shadcn/ui

Source: https://github.com/shadcn-ui/ui
Installed with `npx shadcn@4.23.1 add dropdown-menu popover tooltip separator`
(style `base-nova`); the registry items are the same MIT-licensed source as the
repository.

```
MIT License

Copyright (c) 2023 shadcn

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Modifications to the copied source

- `src/lib/tiptap-utils.ts`: removed the demo image-upload helper and its size
  constant (the upstream sample returned a `template.tiptap.dev` placeholder
  URL); nothing in this app uploads editor images. Two `eslint-disable`
  comments that no longer suppressed anything were removed with it.
- `src/components/tiptap-ui/mark-button/use-mark.ts` and
  `src/components/tiptap-icons/`: sub- and superscript were removed from the
  mark union, icon map and shortcut table, and their icon files deleted, because
  those marks are not registered in this editor's schema.
- `src/components/ui/dropdown-menu.tsx`: the registry's `lucide-react` icon
  import was replaced with this app's existing `Icon` component, so the app
  keeps one icon system.
- `src/components/tiptap-ui-primitive/toolbar/toolbar.tsx`: the roving-item
  collector now skips Base UI focus-guard spans (`[data-base-ui-focus-guard]`).
  Upstream collected every `[tabindex="0"]` descendant, so a popover opening
  inside the toolbar had its guard rewritten as a toolbar item and dismissed
  itself. Navigation and Base UI's own guard tabindex are otherwise unchanged.
- `src/components/tiptap-ui/list-button/use-list.ts`: `toggleList` removes an
  already-active list with the standard Tiptap toggle on the current selection
  instead of first converting the caret into a node selection of the whole list,
  which could not lift it and left the list unremovable from the toolbar. The
  applying path is unchanged.
- Theme: the upstream `_variables.scss` / `_keyframe-animations.scss` were not
  copied. `src/styles/editor-ui-tokens.css` supplies the same custom-property
  names from this app's palette. Component markup, class names and behaviour are
  otherwise unchanged.
