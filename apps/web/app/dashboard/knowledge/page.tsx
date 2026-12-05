'use client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { BookOpen, Pencil, Plus, Sparkles, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { kbArticleSchema, kbTestSchema, updateKbArticleSchema } from '@p3/shared';
import { PageHeader } from '@/components/brand';
import { Button } from '@/components/ui/button';
import { Card, CardTitle } from '@/components/ui/card';
import { Chip } from '@/components/ui/chip';
import { Dialog, DialogActions } from '@/components/ui/dialog';
import { Checkbox, Field, FormError, Input, Textarea } from '@/components/ui/field';
import { Empty, ErrorState, Skeleton } from '@/components/ui/states';
import { api, ApiError, errorMessage } from '@/lib/api';
import { useCan } from '@/lib/auth';
import { useKb, type KbArticle } from '@/lib/queries';
import { formResolver } from '@/lib/zod-messages';

interface TestResult {
  answer: string;
  escalated: boolean;
  toolCalls: { name: string; args: unknown; result: unknown }[];
  matchedArticles: { id: string; title: string; body: string }[];
}

/** The AI's tools, in words a business owner understands. */
const TOOL_LABEL: Record<string, string> = {
  list_services: 'Services list',
  list_room_types: 'Room types',
  check_availability: 'Checked free times',
  create_booking: 'Booking',
  cancel_booking: 'Cancelling',
  reschedule_booking: 'Moving a booking',
  get_my_bookings: 'Their bookings',
  get_business_info: 'Business details',
  search_knowledge_base: 'Knowledge base',
  join_queue: 'Joining the queue',
  get_queue_status: 'Queue status',
  capture_lead: 'Saved as a lead',
  escalate_to_human: 'Passed to staff',
};

export default function KnowledgePage() {
  const can = useCan()('manageCatalog');
  const kb = useKb();
  const [editing, setEditing] = useState<KbArticle | 'new' | null>(null);
  const list = kb.data ?? [];

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Knowledge base"
        description="Answers the AI can give. Write them the way you’d say them."
        actions={
          can && (
            <Button onClick={() => setEditing('new')}>
              <Plus strokeWidth={2} aria-hidden /> New answer
            </Button>
          )
        }
      />
      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-6 xl:grid-cols-[minmax(0,1fr)_420px]">
        <section aria-label="Answers">
          {kb.isPending ? (
            <Skeleton rows={4} />
          ) : kb.isError ? (
            <ErrorState error={kb.error} retry={() => void kb.refetch()} />
          ) : !list.length ? (
            <Card>
              <Empty icon={BookOpen} title="No answers yet" action={can && <Button onClick={() => setEditing('new')}>Write your first answer</Button>}>
                Add the things customers ask most: where you are, parking, payment, lateness, what to bring.
              </Empty>
            </Card>
          ) : (
            <ul className="grid gap-4 md:grid-cols-2">
              {list.map((a) => (
                <li key={a.id}>
                  <Card className="flex h-full flex-col gap-2.5">
                    <div className="flex items-start justify-between gap-3">
                      <h2 className="text-base font-semibold">{a.title}</h2>
                      {can && (
                        <Button variant="ghost" size="sm" className="-mt-2 -mr-2" onClick={() => setEditing(a)} aria-label={`Edit ${a.title}`}>
                          <Pencil strokeWidth={2} aria-hidden /> Edit
                        </Button>
                      )}
                    </div>
                    <p className="text-base whitespace-pre-line text-ink-soft">{a.body}</p>
                    <div className="mt-auto flex flex-wrap items-center gap-2 pt-1">
                      {!a.isActive && <Chip>Hidden from AI</Chip>}
                      {a.tags.length > 0 && <span className="text-sm text-ink-soft">{a.tags.join(' · ')}</span>}
                    </div>
                  </Card>
                </li>
              ))}
            </ul>
          )}
        </section>
        <TryQuestion />
      </div>
      <ArticleDialog article={editing} onClose={() => setEditing(null)} />
    </div>
  );
}

function TryQuestion() {
  const [result, setResult] = useState<TestResult>();
  const [error, setError] = useState<string>();
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<z.infer<typeof kbTestSchema>>({ resolver: formResolver(kbTestSchema), defaultValues: { question: '' } });

  const ask = handleSubmit(async (v) => {
    setError(undefined);
    try {
      setResult(await api<TestResult>('/admin/kb/test', { method: 'POST', body: v }));
    } catch (e) {
      setResult(undefined);
      setError(e instanceof ApiError && e.code === 'AI_UNAVAILABLE' ? 'The AI isn’t reachable right now. Try again in a minute.' : errorMessage(e));
    }
  });
  const used = result ? [...result.matchedArticles.map((a) => a.title), ...new Set(result.toolCalls.map((t) => TOOL_LABEL[t.name] ?? t.name))] : [];

  return (
    <Card className="flex flex-col gap-4 xl:sticky xl:top-6">
      <CardTitle>Try a question</CardTitle>
      <form onSubmit={ask} noValidate className="flex flex-col gap-3">
        <Field label="Ask like a customer would" error={errors.question?.message}>
          {(a) => <Input {...a} placeholder="Are you open on Sunday?" {...register('question')} />}
        </Field>
        <Button type="submit" variant="outline" disabled={isSubmitting} className="self-start">
          <Sparkles strokeWidth={2} aria-hidden /> {isSubmitting ? 'Asking…' : 'See the AI’s answer'}
        </Button>
      </form>
      <FormError>{error}</FormError>
      <div aria-live="polite">
        {result && (
          <div className="flex flex-col gap-2 rounded-[var(--radius-control)] border border-leaf-line bg-leaf p-4 text-deep">
            <span className="text-sm font-semibold tracking-[0.06em] uppercase">{result.escalated ? 'AI would pass this to staff' : 'AI would reply'}</span>
            <p className="text-base whitespace-pre-line text-ink">{result.answer}</p>
            {used.length > 0 && <span className="text-sm">Used: {used.join(' · ')}</span>}
          </div>
        )}
      </div>
      <p className="text-sm text-ink-soft">This preview doesn’t send anything to customers.</p>
    </Card>
  );
}

const articleForm = z.object({
  title: z.string().trim().min(2, 'Give it a short title, like Parking').max(200),
  body: z.string().trim().min(2, 'Write the answer').max(5000),
  tags: z.string().max(800),
  isActive: z.boolean(),
});

function ArticleDialog({ article, onClose }: { article: KbArticle | 'new' | null; onClose: () => void }) {
  const qc = useQueryClient();
  const a = article && article !== 'new' ? article : undefined;
  const [error, setError] = useState<string>();
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<z.infer<typeof articleForm>>({
    resolver: formResolver(articleForm),
    values: { title: a?.title ?? '', body: a?.body ?? '', tags: a?.tags.join(', ') ?? '', isActive: a?.isActive ?? true },
  });
  const close = () => {
    setError(undefined);
    onClose();
  };

  const save = handleSubmit(async (v) => {
    setError(undefined);
    const tags = [...new Set(v.tags.split(',').map((t) => t.trim().toLowerCase()).filter(Boolean))];
    const fields = { title: v.title, body: v.body, tags, isActive: v.isActive };
    try {
      if (a) await api(`/admin/kb/${a.id}`, { method: 'PATCH', body: updateKbArticleSchema.parse(fields) });
      else await api('/admin/kb', { method: 'POST', body: kbArticleSchema.parse(fields) });
      await qc.invalidateQueries({ queryKey: ['kb'] });
      close();
    } catch (e) {
      setError(errorMessage(e));
    }
  });

  const remove = useMutation({
    mutationFn: () => api(`/admin/kb/${a!.id}`, { method: 'DELETE' }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['kb'] });
      close();
    },
    onError: (e) => setError(errorMessage(e)),
  });

  return (
    <Dialog open={!!article} onClose={close} title={a ? 'Edit answer' : 'New answer'}>
      <form onSubmit={save} noValidate className="flex flex-col gap-4">
        <FormError>{error}</FormError>
        <Field label="Title" hint="What the question is about." error={errors.title?.message}>
          {(f) => <Input {...f} autoFocus {...register('title')} />}
        </Field>
        <Field label="Answer" hint="Short and plain. The AI uses your words." error={errors.body?.message}>
          {(f) => <Textarea {...f} rows={5} {...register('body')} />}
        </Field>
        <Field label="Words customers might use (optional)" hint="Separate with commas, like: parking, car, park" error={errors.tags?.message}>
          {(f) => <Input {...f} {...register('tags')} />}
        </Field>
        <Checkbox label="The AI can use this answer" {...register('isActive')} />
        <DialogActions>
          {a && (
            <Button variant="destructive-outline" className="mr-auto" disabled={remove.isPending} onClick={() => remove.mutate()}>
              <Trash2 strokeWidth={2} aria-hidden /> {remove.isPending ? 'Deleting…' : 'Delete'}
            </Button>
          )}
          <Button variant="secondary" onClick={close}>
            Cancel
          </Button>
          <Button type="submit" disabled={isSubmitting}>
            {isSubmitting ? 'Saving…' : 'Save'}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}
