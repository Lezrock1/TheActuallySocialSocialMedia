import { forwardRef, type ComponentPropsWithoutRef } from "react";

const SearchField = forwardRef<HTMLInputElement, ComponentPropsWithoutRef<"input">>(function SearchField({ className = "", ...props }, ref) {
  return (
    <div className="search-field">
      <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor"
        strokeWidth="2" strokeLinecap="round" width="19" height="19">
        <circle cx="10.6" cy="10.6" r="7.3" /><path d="m16.1 16.1 4.7 4.7" />
      </svg>
      <input {...props} ref={ref} type="search" className={`app-search w-full ${className}`} />
    </div>
  );
});

export default SearchField;
