import { Router } from 'express';
import { z } from 'zod';
import * as service from './watch.service';
import * as itemTags from './item-tags';
import { getAiStatus } from './ai-status';
import {
  addItemTagSchema,
  createDomainMoveSchema,
  createSourceSchema,
  listItemsSchema,
  similarSchema,
  magazineSchema,
  previewSchema,
  readAllSchema,
  renameCategorySchema,
  deleteCategorySchema,
  categoryHiddenSchema,
  reorderSourcesSchema,
  saveCredentialSchema,
  titleTranslationsSchema,
  summarySchema,
  summarizeTextSchema,
  hiddenPinSchema,
  hiddenUnlockSchema,
  hiddenKindsSchema,
  updateItemSchema,
  updateSourceSchema,
  verifyCredentialSchema,
} from './watch.schema';

export const watchRouter = Router();

// POST /api/v1/watch/preview  →  aree suggerite o elementi di un selettore
watchRouter.post('/preview', async (req, res, next) => {
  try {
    res.json(await service.preview(previewSchema.parse(req.body), req.user.id));
  } catch (err) { next(err); }
});

// ── Fonti ─────────────────────────────────────────────────────────────────────

// Sblocco delle sezioni nascoste: token nell'header X-Hidden-Unlock (vedi POST /hidden/unlock)
const reveal = (req: { user: { id: string }; header: (n: string) => string | undefined }) =>
  service.hiddenUnlocked(req.header('X-Hidden-Unlock'), req.user.id);

watchRouter.get('/sources', async (req, res, next) => {
  try {
    res.json(await service.listSources(req.user.id, reveal(req)));
  } catch (err) { next(err); }
});

// ── Sezioni nascoste (PIN) ──
watchRouter.get('/hidden/status', async (req, res, next) => {
  try {
    res.json(await service.hiddenStatus(req.user.id));
  } catch (err) { next(err); }
});

watchRouter.post('/hidden/pin', async (req, res, next) => {
  try {
    res.json(await service.setHiddenPin(req.user.id, hiddenPinSchema.parse(req.body)));
  } catch (err) { next(err); }
});

watchRouter.post('/hidden/unlock', async (req, res, next) => {
  try {
    res.json(await service.unlockHidden(req.user.id, hiddenUnlockSchema.parse(req.body).pin));
  } catch (err) { next(err); }
});

watchRouter.put('/categories/hidden-section', async (req, res, next) => {
  try {
    const { name, hidden } = categoryHiddenSchema.parse(req.body);
    res.json(await service.setCategoryHiddenSection(name, hidden, req.user.id));
  } catch (err) { next(err); }
});

watchRouter.post('/sources', async (req, res, next) => {
  try {
    res.status(201).json(await service.createSource(createSourceSchema.parse(req.body), req.user.id));
  } catch (err) { next(err); }
});

// Prima di /sources/:id
watchRouter.put('/sources/order', async (req, res, next) => {
  try {
    res.json(await service.reorderSources(reorderSourcesSchema.parse(req.body).ids, req.user.id));
  } catch (err) { next(err); }
});

watchRouter.post('/categories/rename', async (req, res, next) => {
  try {
    const { from, to } = renameCategorySchema.parse(req.body);
    res.json(await service.renameCategory(from, to, req.user.id));
  } catch (err) { next(err); }
});

// Elimina una categoria con tutte le sue fonti e aggiornamenti (irreversibile)
watchRouter.post('/categories/delete', async (req, res, next) => {
  try {
    const { name } = deleteCategorySchema.parse(req.body);
    res.json(await service.deleteCategory(name, req.user.id));
  } catch (err) { next(err); }
});

// Tipi di fonte spenti negli aggiornamenti (siti, forum, YouTube)
watchRouter.get('/hidden-kinds', async (req, res, next) => {
  try {
    res.json({ kinds: [...(await service.hiddenKinds(req.user.id))] });
  } catch (err) { next(err); }
});

watchRouter.put('/hidden-kinds', async (req, res, next) => {
  try {
    res.json(await service.setHiddenKinds(hiddenKindsSchema.parse(req.body).kinds, req.user.id));
  } catch (err) { next(err); }
});

watchRouter.put('/categories/hidden', async (req, res, next) => {
  try {
    const { name, hidden } = categoryHiddenSchema.parse(req.body);
    res.json(await service.setCategoryHidden(name, hidden, req.user.id));
  } catch (err) { next(err); }
});

watchRouter.patch('/sources/:id', async (req, res, next) => {
  try {
    res.json(await service.updateSource(req.params.id, updateSourceSchema.parse(req.body), req.user.id));
  } catch (err) { next(err); }
});

watchRouter.delete('/sources/:id', async (req, res, next) => {
  try {
    await service.deleteSource(req.params.id, req.user.id);
    res.status(204).send();
  } catch (err) { next(err); }
});

watchRouter.post('/sync', async (req, res, next) => {
  try {
    res.json(await service.syncAll(req.user.id));
  } catch (err) { next(err); }
});

watchRouter.post('/sources/:id/check', async (req, res, next) => {
  try {
    res.json(await service.checkNow(req.params.id, req.user.id));
  } catch (err) { next(err); }
});

watchRouter.get('/sources/:id/checks', async (req, res, next) => {
  try {
    res.json(await service.listChecks(req.params.id, req.user.id));
  } catch (err) { next(err); }
});

// Articoli della fonte usciti negli ultimi 7 giorni, letti compresi
watchRouter.get('/sources/:id/week', async (req, res, next) => {
  try {
    res.json(await service.sourceWeek(req.params.id, req.user.id));
  } catch (err) { next(err); }
});

// ── Elementi ──────────────────────────────────────────────────────────────────

watchRouter.get('/items', async (req, res, next) => {
  try {
    res.json(await service.listItems(listItemsSchema.parse(req.query), req.user.id, reveal(req)));
  } catch (err) { next(err); }
});

// Rivista: una selezione a quota per fonte, divisa per categoria
watchRouter.get('/magazine', async (req, res, next) => {
  try {
    res.json(await service.magazine(magazineSchema.parse(req.query), req.user.id, reveal(req)));
  } catch (err) { next(err); }
});

// Stato dell'AI (DeepSeek): tipo, modello e credito residuo
watchRouter.get('/ai-status', async (_req, res, next) => {
  try {
    res.json(await getAiStatus());
  } catch (err) { next(err); }
});

// Una pagina del PDF, come immagine. Si scarica solo a questa richiesta.
watchRouter.get('/items/:id/pdf', async (req, res, next) => {
  try {
    const page = z.coerce.number().int().min(1).max(40).parse(req.query.page ?? '1');
    const { png, pages } = await service.itemPdf(req.params.id, req.user.id, page);
    res.set({
      'Content-Type': 'image/png',
      'Content-Disposition': 'inline',
      'Cache-Control': 'private, max-age=86400',
      'X-Pdf-Pages': String(pages),
      'X-Content-Type-Options': 'nosniff',
    });
    res.send(png);
  } catch (err) { next(err); }
});

// Copertina dell'elemento: cercata la prima volta, poi resta salvata
watchRouter.get('/items/:id/image', async (req, res, next) => {
  try {
    res.json(await service.itemImage(req.params.id, req.user.id));
  } catch (err) { next(err); }
});

// Traduzioni italiane dei titoli, per poterli cercare (prima di /items/:id)
watchRouter.put('/items/title-translations', async (req, res, next) => {
  try {
    res.json(await service.saveTitleTranslations(req.user.id, titleTranslationsSchema.parse(req.body).pairs));
  } catch (err) { next(err); }
});

// Prima di /items/:id, altrimenti "read-all" verrebbe letto come id
watchRouter.post('/items/read-all', async (req, res, next) => {
  try {
    const scope = readAllSchema.parse(req.body ?? {});
    const result = await service.markAllRead(req.user.id, scope, reveal(req));
    // Traccia chi segna letti in blocco (per capire perché certe fonti "spariscono"
    // dalla rivista): scope della chiamata, origine e quante righe toccate.
    console.log(`[read-all] scope=${JSON.stringify(scope)} updated=${result.updated} ua="${(req.get('user-agent') ?? '').slice(0, 80)}" ip=${req.ip} ref="${(req.get('referer') ?? '').slice(0, 120)}"`);
    res.json(result);
  } catch (err) { next(err); }
});

// Tag su un aggiornamento (parola selezionata): diventa anche chip di ricerca
watchRouter.post('/items/:id/tags', async (req, res, next) => {
  try {
    res.status(201).json(await itemTags.addItemTag(req.params.id, addItemTagSchema.parse(req.body).word, req.user.id));
  } catch (err) { next(err); }
});

watchRouter.delete('/items/:id/tags/:tagId', async (req, res, next) => {
  try {
    await itemTags.removeItemTag(req.params.id, req.params.tagId, req.user.id);
    res.status(204).end();
  } catch (err) { next(err); }
});

watchRouter.get('/search-chips', async (req, res, next) => {
  try {
    res.json(await service.searchChips(req.user.id, reveal(req)));
  } catch (err) { next(err); }
});

watchRouter.delete('/search-chips/:tagId', async (req, res, next) => {
  try {
    await itemTags.removeSearchChip(req.params.tagId, req.user.id);
    res.status(204).end();
  } catch (err) { next(err); }
});

watchRouter.patch('/items/:id', async (req, res, next) => {
  try {
    res.json(await service.updateItem(req.params.id, updateItemSchema.parse(req.body), req.user.id));
  } catch (err) { next(err); }
});

watchRouter.get('/items/:id', async (req, res, next) => {
  try {
    res.json(await service.getItem(req.params.id, req.user.id));
  } catch (err) { next(err); }
});

watchRouter.get('/items/:id/content', async (req, res, next) => {
  try {
    res.json(await service.itemContent(req.params.id, req.user.id));
  } catch (err) { next(err); }
});

// "Cerca simili": gli altri aggiornamenti sullo stesso tema, ordinati per soggetti condivisi
watchRouter.get('/items/:id/similar', async (req, res, next) => {
  try {
    res.json(await service.similarItems(req.params.id, similarSchema.parse(req.query), req.user.id, reveal(req)));
  } catch (err) { next(err); }
});

watchRouter.post('/items/:id/summary', async (req, res, next) => {
  try {
    res.json(await service.itemSummary(req.params.id, req.user.id, summarySchema.parse(req.body ?? {})));
  } catch (err) { next(err); }
});

watchRouter.post('/items/:id/brief', async (req, res, next) => {
  try {
    res.json(await service.itemBrief(req.params.id, req.user.id, summarySchema.parse(req.body ?? {})));
  } catch (err) { next(err); }
});

watchRouter.post('/summarize', async (req, res, next) => {
  try {
    res.json(await service.summarizeText(req.user.id, summarizeTextSchema.parse(req.body ?? {})));
  } catch (err) { next(err); }
});

watchRouter.post('/items/:id/save', async (req, res, next) => {
  try {
    res.json(await service.saveAsBookmark(req.params.id, req.user.id));
  } catch (err) { next(err); }
});

// ── Accessi ai siti (cookie) ──────────────────────────────────────────────────

watchRouter.get('/credentials', async (req, res, next) => {
  try {
    res.json(await service.listCredentials(req.user.id));
  } catch (err) { next(err); }
});

// Crea o sostituisce l'accesso del dominio e lo prova subito
watchRouter.put('/credentials', async (req, res, next) => {
  try {
    res.json(await service.saveCredential(saveCredentialSchema.parse(req.body), req.user.id));
  } catch (err) { next(err); }
});

watchRouter.post('/credentials/:id/verify', async (req, res, next) => {
  try {
    const { testUrl } = verifyCredentialSchema.parse(req.body ?? {});
    res.json(await service.verifyCredential(req.params.id, req.user.id, testUrl));
  } catch (err) { next(err); }
});

watchRouter.delete('/credentials/:id', async (req, res, next) => {
  try {
    await service.deleteCredential(req.params.id, req.user.id);
    res.status(204).send();
  } catch (err) { next(err); }
});

// ── Cambi di dominio ──────────────────────────────────────────────────────────

watchRouter.get('/domain-moves', async (req, res, next) => {
  try {
    res.json(await service.listDomainMoves(req.user.id));
  } catch (err) { next(err); }
});

watchRouter.post('/domain-moves', async (req, res, next) => {
  try {
    res.status(201).json(await service.createDomainMove(createDomainMoveSchema.parse(req.body), req.user.id));
  } catch (err) { next(err); }
});

watchRouter.post('/domain-moves/:id/apply', async (req, res, next) => {
  try {
    res.json(await service.applyDomainMove(req.params.id, req.user.id));
  } catch (err) { next(err); }
});

watchRouter.post('/domain-moves/:id/dismiss', async (req, res, next) => {
  try {
    await service.dismissDomainMove(req.params.id, req.user.id);
    res.status(204).send();
  } catch (err) { next(err); }
});
