import React, { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { HeartHandshake, RefreshCw, Clock3 } from 'lucide-react';
import { adminAPI } from '../../services/api';
import { fdate } from '../../utils/date';

function ageInDays(value) {
  const created = new Date(
    typeof value === 'string' && /^\d{4}-\d\d-\d\d /.test(value)
      ? value.replace(' ', 'T') + 'Z'
      : value
  );
  return Math.max(0, Math.floor((Date.now() - created.getTime()) / 86400000)) || 0;
}

export default function FollowUpsView({
  dashboardMetrics,
  leaders = [],
  showMessage,
  initialPerson
}) {
  const [, setParams] = useSearchParams();
  const [tasks, setTasks] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [filter, setFilter] = useState('open');
  const [search, setSearch] = useState('');
  const [owner, setOwner] = useState('');
  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await adminAPI.getFollowUpTasks();
      setTasks(res.data);
    } catch {
      setError('Could not load follow-ups. Refresh to try again.');
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    load();
  }, [load]);
  const busy = loading || saving || !!error;
  const matches = (item, id) =>
    (!initialPerson || String(id) === initialPerson) &&
    [item.full_name, item.section_name, item.owner_name, item.reason].some((value) =>
      String(value || '')
        .toLowerCase()
        .includes(search.trim().toLowerCase())
    );
  const attention = dashboardMetrics?.needsAttention;
  const people = new Map();
  for (const visitor of attention?.visitors || [])
    people.set(visitor.id, { ...visitor, type: 'Visitor', reason: 'New visitor' });
  for (const person of attention?.absentees || [])
    people.set(person.id, { ...person, type: 'Member', reason: 'Three recorded absences' });
  const candidates = [...people.values()].filter((person) => matches(person, person.id));
  const openByPerson = new Set(
    tasks.filter((t) => t.status === 'open').map((t) => String(t.person_id))
  );
  const filtered = tasks.filter((task) => matches(task, task.person_id));
  const open = filtered.filter((task) => task.status === 'open');
  const groups = {
    open,
    unassigned: open.filter((task) => !task.owner_id),
    waiting: open.filter((task) => ageInDays(task.created_at) >= 7),
    done: filtered.filter((task) => task.status === 'done')
  };
  async function save(operation, message, nextFilter) {
    if (busy) return;
    setSaving(true);
    try {
      await operation();
      if (nextFilter) setFilter(nextFilter);
      await load();
      showMessage?.(message);
    } catch (err) {
      showMessage?.(err.response?.data?.error || 'Could not save follow-up. Try again.', 4000);
    } finally {
      setSaving(false);
    }
  }
  function create(person) {
    return save(
      () =>
        adminAPI.createFollowUpTask({
          person_type: person.type,
          person_id: person.id,
          full_name: person.full_name,
          section_name: person.section_name,
          reason: person.reason,
          owner_id: owner ? Number(owner) : null
        }),
      'Follow-up created for ' + person.full_name + '.',
      'open'
    );
  }
  const options = leaders.map((l) => (
    <option key={l.id} value={l.id}>
      {l.full_name}
    </option>
  ));
  return (
    <div className="space-y-5 animate-fade-in">
      <header className="card space-y-4 p-4 sm:p-6">
        <div className="flex items-center gap-3">
          <HeartHandshake className="h-7 w-7 shrink-0 text-primary-600" />
          <div className="flex-1">
            <h2 className="text-title-2 font-semibold text-label">Follow-ups</h2>
            <p className="text-footnote text-secondary-label">
              Welcome visitors and check in with people who missed three gatherings.
            </p>
          </div>
          <button
            className="btn-secondary btn-sm"
            aria-label="Refresh tasks"
            disabled={loading || saving}
            onClick={load}
          >
            <RefreshCw className="h-4 w-4" />
          </button>
        </div>
        {initialPerson && (
          <button
            className="btn-secondary btn-sm"
            onClick={() =>
              setParams((prev) => {
                prev.delete('person');
                return prev;
              })
            }
          >
            Showing one person · Show everyone
          </button>
        )}
        <input
          className="input w-full"
          aria-label="Search follow-ups"
          type="search"
          placeholder="Search by name, section, leader or reason"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        {error && (
          <p role="alert" className="text-system-red">
            {error}
          </p>
        )}
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {Object.entries({
            open: 'Open',
            unassigned: 'Unassigned',
            waiting: 'Open 7+ days',
            done: 'Completed'
          }).map(([key, label]) => (
            <button
              key={key}
              aria-pressed={filter === key}
              onClick={() => setFilter(key)}
              className={
                'rounded-xl p-3 text-left text-footnote font-medium focus-ring ' +
                (filter === key ? 'bg-primary-700 text-white' : 'bg-system-fill text-label')
              }
            >
              {label}
              <span className="block text-title-2 font-semibold tabular-nums">
                {loading || error ? '—' : groups[key].length}
              </span>
            </button>
          ))}
        </div>
      </header>
      <div className="grid items-start gap-5 xl:grid-cols-2">
        <section className="card min-w-0 space-y-3 p-4 sm:p-5">
          <h3 className="text-headline font-semibold text-label">Care queue</h3>
          <p className="text-footnote text-secondary-label">
            {filter === 'done'
              ? 'Search covers the latest 100 completed tasks.'
              : 'Oldest first. Assignments are recorded here. No message is sent.'}
          </p>
          <div role="status" className="text-footnote text-secondary-label">
            {loading
              ? 'Loading tasks…'
              : error
                ? 'Tasks unavailable.'
                : !groups[filter].length
                  ? 'No tasks match this view.'
                  : ''}
          </div>
          {!loading &&
            !error &&
            groups[filter].map((task) => {
              const done = task.status === 'done';
              const age = ageInDays(task.created_at);
              const duplicate = done && task.person_id && openByPerson.has(String(task.person_id));
              return (
                <article key={task.id} className="space-y-3 rounded-xl bg-system-fill p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h4 className="break-words font-semibold text-label">{task.full_name}</h4>
                    <span
                      className={
                        'inline-flex items-center gap-1 text-xs font-semibold ' +
                        (!done && age >= 7
                          ? 'text-amber-800 dark:text-amber-300'
                          : 'text-secondary-label')
                      }
                    >
                      <Clock3 className="h-3 w-3" />
                      {done
                        ? 'Completed ' + (task.completed_at ? fdate(task.completed_at) : '')
                        : age
                          ? age + 'd open'
                          : 'Under 1 day'}
                    </span>
                  </div>
                  <p className="text-footnote text-secondary-label">
                    {task.section_name || 'No section'} · {task.reason}
                  </p>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    {done ? (
                      <span className="text-sm text-secondary-label">
                        {task.owner_name || 'Unassigned'}
                      </span>
                    ) : (
                      <select
                        className="select min-h-11 min-w-0 flex-1"
                        disabled={busy}
                        aria-label={'Leader for ' + task.full_name}
                        value={task.owner_id || ''}
                        onChange={(e) => {
                          const id = Number(e.target.value) || null;
                          save(
                            () => adminAPI.updateFollowUpTask(task.id, { owner_id: id }),
                            'Assignment updated.'
                          );
                        }}
                      >
                        <option value="">Unassigned</option>
                        {task.owner_id &&
                          !leaders.some((l) => String(l.id) === String(task.owner_id)) && (
                            <option value={task.owner_id}>
                              {task.owner_name || 'Current leader'}
                            </option>
                          )}
                        {options}
                      </select>
                    )}
                    <button
                      className="btn-secondary btn-sm min-h-11"
                      disabled={busy || !!duplicate}
                      onClick={() =>
                        save(
                          () =>
                            adminAPI.updateFollowUpTask(task.id, {
                              status: done ? 'open' : 'done'
                            }),
                          done ? 'Task reopened.' : 'Task completed.',
                          done ? 'open' : null
                        )
                      }
                    >
                      {duplicate ? 'Already open' : done ? 'Reopen' : 'Mark done'}
                    </button>
                  </div>
                </article>
              );
            })}
        </section>
        <section className="card min-w-0 space-y-3 p-4 sm:p-5">
          <h3 className="text-headline font-semibold text-label">People to review</h3>
          <label className="block text-footnote text-secondary-label">
            Assign new follow-ups to
            <select
              className="select mt-1 min-h-11 w-full"
              value={owner}
              onChange={(e) => setOwner(e.target.value)}
            >
              <option value="">Assign later</option>
              {options}
            </select>
          </label>
          {!attention ? (
            <p className="text-sm text-secondary-label">Attendance suggestions unavailable.</p>
          ) : !candidates.length ? (
            <p className="text-sm text-secondary-label">No matching suggestions.</p>
          ) : null}
          {candidates.map((person) => {
            const active = openByPerson.has(String(person.id));
            const last = tasks.find(
              (t) => t.status === 'done' && String(t.person_id) === String(person.id)
            );
            return (
              <article key={person.id} className="space-y-2 rounded-xl bg-system-fill p-4">
                <h4 className="break-words font-semibold text-label">{person.full_name}</h4>
                <p className="text-footnote text-secondary-label">
                  {person.section_name} · {person.reason} {person.date && fdate(person.date)}
                </p>
                {person.service_history?.map(({ service, dates }) => (
                  <div key={service} className="text-footnote text-secondary-label">
                    <strong>{service}</strong>
                    <div className="mt-1 flex flex-wrap gap-1">
                      {dates.map((date) => (
                        <time
                          key={date}
                          dateTime={date}
                          className="rounded-lg bg-system-orange/10 px-2 py-1"
                        >
                          {fdate(date)}
                        </time>
                      ))}
                    </div>
                  </div>
                ))}
                {last?.completed_at && (
                  <p className="text-xs text-secondary-label">
                    Last completed {fdate(last.completed_at)}
                  </p>
                )}
                <button
                  disabled={busy || active}
                  className="btn-primary btn-sm min-h-11 disabled:opacity-60"
                  onClick={() => create(person)}
                >
                  {active
                    ? 'Already in queue'
                    : last
                      ? 'Start another follow-up'
                      : 'Create follow-up'}
                </button>
              </article>
            );
          })}
        </section>
      </div>
    </div>
  );
}
