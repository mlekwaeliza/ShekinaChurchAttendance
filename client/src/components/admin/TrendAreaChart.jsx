import React from 'react';
import {
  AreaChart,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer
} from 'recharts';

// Brand teal for the series; grid and axis colors are themed centrally in
// index.css (see the recharts overrides at the bottom of the utilities layer).
const TrendAreaChart = ({ data }) => (
  <ResponsiveContainer width="100%" height={260}>
    <AreaChart data={data} margin={{ top: 5, right: 10, left: -20, bottom: 0 }}>
      <defs>
        <linearGradient id="presentGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#398361" stopOpacity={0.16} />
          <stop offset="100%" stopColor="#398361" stopOpacity={0.01} />
        </linearGradient>
      </defs>
      <CartesianGrid
        strokeDasharray="3 5"
        vertical={false}
        stroke="rgb(var(--separator))"
        strokeOpacity={0.6}
      />
      <XAxis
        dataKey="label"
        tick={{ fontSize: 11, fill: 'rgb(var(--secondary-label))' }}
        tickLine={false}
        axisLine={false}
      />
      <YAxis
        tick={{ fontSize: 11, fill: 'rgb(var(--secondary-label))' }}
        tickLine={false}
        axisLine={false}
        allowDecimals={false}
      />
      <Tooltip
        formatter={(v) => [`${v} present`, 'Attendance']}
        labelStyle={{ fontSize: 12, fontWeight: 600 }}
        contentStyle={{
          borderRadius: 8,
          border: '1px solid rgb(var(--separator))',
          backgroundColor: 'rgb(var(--system-background))',
          color: 'rgb(var(--label))',
          boxShadow: '0 8px 28px rgba(16,24,40,0.12)',
          fontSize: 12
        }}
      />
      <Area
        type="monotone"
        dataKey="present"
        stroke="#398361"
        strokeWidth={2}
        fill="url(#presentGrad)"
      />
    </AreaChart>
  </ResponsiveContainer>
);

export default TrendAreaChart;
