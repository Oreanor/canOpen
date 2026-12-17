// Edit mode: one editor per kind of file. Loaded on first use.
import { t } from './t.js';
import * as common from './edit/common.js';
import { videoEditor } from './edit/video.js';
import { audioEditor } from './edit/audio.js';
import { imageEditor } from './edit/image.js';
import { modelEditor } from './edit/model.js';

export const { call, dialog, ask, askUnsaved, field, select, el, job, showError, isDialogOpen, saveDialog } = common;

/** Kinds that have an editor. */
export const editable = f => ['video', 'audio', 'image', 'decoded', 'model', 'text'].includes(f?.k);

/**
 * Starts the editor for ctx.file. ctx: { file, url, stage, video, image, model, doc, viewer, dirty(b), opened(path),
 * say(text), info(text), setTextures(on), texturesChanged() }. Returns { keydown(e), dirty(), save(), close() }.
 * keydown answers true (handled), 'native' (leave the key to the page) or false (not ours).
 */
export async function start(ctx) {
  const k = ctx.file.k;
  if (k === 'video') return videoEditor(ctx);
  if (k === 'audio') return audioEditor(ctx);
  if (k === 'image' || k === 'decoded') return imageEditor(ctx);
  if (k === 'model') return modelEditor(ctx);
  if (k === 'text') {
    const url = './texted.js'; // a separate bundle, kept out of this one
    const m = await import(url);
    return m.textEditor(ctx, common);
  }
  throw new Error(t('Этот файл пока не правится'));
}
