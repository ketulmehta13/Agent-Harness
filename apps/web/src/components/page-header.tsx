export function PageHeader({ title, description, actions }: { title: string; description?: string; actions?: React.ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
      <div className="space-y-1">
        <h1 className="text-xl font-semibold tracking-tight sm:text-2xl">{title}</h1>
        {description && <p className="text-muted-foreground">{description}</p>}
      </div>
      {actions && <div className="flex items-center gap-2">{actions}</div>}
    </div>
  );
}

export function EmptyState({ icon, title, description, action }: { icon: React.ReactNode; title: string; description: string; action?: React.ReactNode }) {
  return (
    <div className="surface flex flex-col items-center gap-3 px-6 py-14 text-center animate-in-up">
      <span className="grid size-10 place-items-center rounded-full bg-accent text-primary">{icon}</span>
      <div className="space-y-1">
        <p className="text-[15px] font-semibold">{title}</p>
        <p className="max-w-sm text-muted-foreground">{description}</p>
      </div>
      {action}
    </div>
  );
}
