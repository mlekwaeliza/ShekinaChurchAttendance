import React from 'react';
import { Church } from 'lucide-react';

const BrandMark = ({ compact = false, inverse = false, className = '' }) => (
  <div
    className={`inline-flex items-center gap-3 ${inverse ? 'brand-mark-inverse' : ''} ${className}`}
  >
    <div className="brand-mark-symbol" aria-hidden="true">
      <Church className="h-5 w-5" strokeWidth={1.8} />
    </div>
    {!compact && (
      <div className="min-w-0">
        <p className={`brand-mark-name ${inverse ? 'text-white' : 'text-label'}`}>Shekina</p>
        <p className={`brand-mark-kicker ${inverse ? 'text-white/70' : 'text-secondary-label'}`}>
          Church management
        </p>
      </div>
    )}
  </div>
);

export default BrandMark;
