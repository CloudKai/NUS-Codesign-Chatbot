/**
 * One import surface for the copied editor UI foundation.
 *
 * Both authoring surfaces (document toolbar, canvas chrome) import from here so
 * the component vocabulary stays identical: the Tiptap UI primitives for
 * formatting controls, and the registry Base UI wrappers for menus, popovers and
 * tooltips. Nothing in this file registers a ProseMirror extension; the editor
 * instance and its schema still come from the caller.
 *
 * Menu/popover content renders in a portal at `document.body`. Those portals
 * inherit the theme variables from `:root`; a portal container may also carry
 * `className="ui-theme"` (see `src/styles/editor-ui-tokens.css`).
 */
export { Toolbar } from './tiptap-ui-primitive/toolbar';
export { Button, ShortcutDisplay } from './tiptap-ui-primitive/button';
export { Badge } from './tiptap-ui-primitive/badge';
export { Separator } from './tiptap-ui-primitive/separator';
export { Spacer } from './tiptap-ui-primitive/spacer';
export { Tooltip, TooltipContent, TooltipTrigger } from './tiptap-ui-primitive/tooltip';
export { TooltipProvider } from './ui/tooltip';

export { MarkButton } from './tiptap-ui/mark-button';
export { HeadingButton } from './tiptap-ui/heading-button';
export { ListButton } from './tiptap-ui/list-button';
export { UndoRedoButton } from './tiptap-ui/undo-redo-button';

export {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel,
  DropdownMenuSeparator, DropdownMenuTrigger,
} from './ui/dropdown-menu';
export { Popover, PopoverContent, PopoverTrigger } from './ui/popover';
