export default function DashboardHome() {
  const tiles = [
    { label: "Today's bookings", value: '—' },
    { label: 'In the queue', value: '—' },
    { label: 'Chats waiting for staff', value: '—' },
  ];
  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">Today</h1>
      <div className="grid gap-4 sm:grid-cols-3">
        {tiles.map((t) => (
          <div key={t.label} className="rounded-lg border p-4">
            <div className="text-sm text-muted-foreground">{t.label}</div>
            <div className="mt-1 text-3xl font-semibold">{t.value}</div>
          </div>
        ))}
      </div>
    </div>
  );
}
