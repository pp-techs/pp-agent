import * as React from "react";
import { Button } from "@workspace/ui/components/button";
import { Input } from "@workspace/ui/components/input";
import { ChevronDownIcon, ChevronUpIcon, SearchIcon } from "lucide-react";
import { useTranslation } from "react-i18next";

/** Lists longer than this show `SHOWN` rows and a "Show more" button. */
const FOLD_ABOVE = 6;
const SHOWN = 5;
/** Lists longer than this get a search box, when the caller says what to search. */
const SEARCH_ABOVE = 10;

/**
 * A list that stays short: past six items it shows five and a "Show more (n)" button, and past
 * ten a search box. Searching shows every match.
 */
export function MoreList<T>({
  items,
  render,
  searchText,
  container = (rows) => rows,
  className = "flex flex-col gap-2.5",
}: {
  items: readonly T[];
  render: (item: T) => React.ReactNode;
  /** The text a search matches; no search box without it. */
  searchText?: (item: T) => string;
  /** Wraps the rows, e.g. in an `ItemGroup`. */
  container?: (rows: React.ReactNode) => React.ReactNode;
  className?: string;
}) {
  const { t } = useTranslation("common");
  const [open, setOpen] = React.useState(false);
  const [query, setQuery] = React.useState("");
  const searchable = searchText !== undefined && items.length > SEARCH_ABOVE;
  const needle = query.trim().toLowerCase();
  const matches =
    searchable && needle
      ? items.filter((item) => searchText(item).toLowerCase().includes(needle))
      : items;
  const folds = !needle && matches.length > FOLD_ABOVE;
  const shown = folds && !open ? matches.slice(0, SHOWN) : matches;

  return (
    <div className={className}>
      {searchable && (
        <div className="relative">
          <SearchIcon className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            // Inside an editor's form, Enter would save it.
            onKeyDown={(event) => event.key === "Enter" && event.preventDefault()}
            placeholder={t("list.search", { count: items.length })}
            aria-label={t("actions.search")}
            className="pl-9"
          />
        </div>
      )}
      {matches.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("list.noMatch")}</p>
      ) : (
        container(shown.map(render))
      )}
      {folds && (
        <div>
          <Button type="button" variant="ghost" size="sm" onClick={() => setOpen(!open)}>
            {open ? <ChevronUpIcon /> : <ChevronDownIcon />}
            {open ? t("list.showLess") : t("list.showMore", { count: matches.length - SHOWN })}
          </Button>
        </div>
      )}
    </div>
  );
}
