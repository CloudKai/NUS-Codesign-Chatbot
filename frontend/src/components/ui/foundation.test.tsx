/**
 * @vitest-environment jsdom
 */
/**
 * Shared menu and popover primitives open, close and keep keyboard dismissal.
 *
 * Guards the foundation the document and canvas toolbars both import: the Base
 * UI wrappers must be usable from a plain trigger, must render their content
 * into a portal (so panel overflow cannot clip them), and must close on Escape.
 * The `@/` imports also prove the tsconfig/vitest alias resolves.
 */
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';

afterEach(cleanup);

it('opens a menu into a portal and closes it on Escape', async () => {
  const chosen = vi.fn();
  render(
    <DropdownMenu>
      <DropdownMenuTrigger>Node actions</DropdownMenuTrigger>
      <DropdownMenuContent>
        <DropdownMenuItem onClick={() => chosen('edit')}>Edit</DropdownMenuItem>
        <DropdownMenuItem onClick={() => chosen('remove')}>Remove</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>,
  );

  fireEvent.click(screen.getByRole('button', { name: 'Node actions' }));
  const edit = await screen.findByRole('menuitem', { name: 'Edit' });
  // Portalled, so it is not inside the trigger's own container element.
  expect(edit.closest('[data-slot="dropdown-menu-content"]')).not.toBeNull();

  fireEvent.click(edit);
  expect(chosen).toHaveBeenCalledWith('edit');
  await waitFor(() => expect(screen.queryByRole('menuitem', { name: 'Edit' })).toBeNull());

  fireEvent.click(screen.getByRole('button', { name: 'Node actions' }));
  await screen.findByRole('menuitem', { name: 'Remove' });
  fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
  await waitFor(() => expect(screen.queryByRole('menuitem', { name: 'Remove' })).toBeNull());
});

it('opens a popover with a labelled field and closes it on Escape', async () => {
  render(
    <Popover>
      <PopoverTrigger>Rename node</PopoverTrigger>
      <PopoverContent>
        <label htmlFor="foundation-rename">Title</label>
        <input id="foundation-rename" defaultValue="Students cross unsafely" />
      </PopoverContent>
    </Popover>,
  );

  fireEvent.click(screen.getByRole('button', { name: 'Rename node' }));
  const field = await screen.findByLabelText('Title');
  expect(field).toHaveProperty('value', 'Students cross unsafely');

  fireEvent.keyDown(field, { key: 'Escape' });
  await waitFor(() => expect(screen.queryByLabelText('Title')).toBeNull());
});

