import React from 'react';
import { CalendarCheck, ClipboardList, Megaphone, UserPlus } from 'lucide-react';

const QuickActionsBar = ({
  serviceTypes,
  selectedServiceId,
  onServiceChange,
  onMarkAttendance,
  onAddMember,
  onSendAnnouncement,
  onViewFollowUps
}) => {
  const services = serviceTypes.filter(
    (service) => !/\bleader(?:s|ship)?\b/i.test(String(service.name || '').trim())
  );
  const actions = [
    { label: 'Attendance', icon: ClipboardList, onClick: onMarkAttendance },
    { label: 'New members', icon: UserPlus, onClick: onAddMember },
    { label: 'Announcement', icon: Megaphone, onClick: onSendAnnouncement },
    { label: 'Follow-ups', icon: CalendarCheck, onClick: onViewFollowUps }
  ];

  return (
    <section
      aria-label="Service filter and shortcuts"
      className="product-surface flex flex-col gap-4 p-4 lg:flex-row lg:items-end lg:justify-between"
    >
      <div className="min-w-0 max-w-sm flex-1">
        <label htmlFor="dashboard-service" className="input-label mb-1.5">
          Service or gathering
        </label>
        <select
          id="dashboard-service"
          className="select min-h-[42px]"
          value={selectedServiceId}
          onChange={(event) =>
            onServiceChange(event.target.value === 'all' ? 'all' : Number(event.target.value))
          }
        >
          {!services.some((service) => String(service.id) === String(selectedServiceId)) &&
            selectedServiceId !== 'all' && (
              <option value={selectedServiceId}>Selected service</option>
            )}
          {services.map((service) => (
            <option key={service.id} value={service.id}>
              {service.name}
            </option>
          ))}
          <option value="all">All services</option>
        </select>
      </div>
      <div
        className="grid min-w-0 grid-cols-1 gap-2 min-[360px]:grid-cols-2 lg:flex lg:flex-wrap lg:justify-end"
        aria-label="Quick actions"
      >
        {actions.map(({ label, icon: Icon, onClick }, index) => (
          <button
            type="button"
            key={label}
            onClick={onClick}
            className={`${index === 0 ? 'btn-primary' : 'btn-secondary'} focus-ring min-h-[42px] min-w-0 justify-start px-3 text-left`}
          >
            <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span className="min-w-0 break-words leading-snug">{label}</span>
          </button>
        ))}
      </div>
    </section>
  );
};

export default QuickActionsBar;
