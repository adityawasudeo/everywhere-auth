import { matchBrand, pickContrastingForeground, type AccountRecord } from '@everywhere-auth/core';
import { ServiceIcon } from './ServiceIcon.js';

export interface AccountTileProps {
  account: AccountRecord;
  onSelect: (account: AccountRecord) => void;
}

export function AccountTile({ account, onSelect }: AccountTileProps) {
  const resolved = matchBrand({
    brandSlug: account.brandSlug,
    issuer: account.issuer,
    accountId: account.accountId,
    displayName: account.displayName,
  });

  const backgroundColor = account.customColor ?? resolved.backgroundColor;
  const foregroundColor = account.customColor
    ? pickContrastingForeground(account.customColor)
    : resolved.foregroundColor;

  return (
    <button
      type="button"
      onClick={() => onSelect(account)}
      data-testid="account-tile"
      data-account-id={account.id}
      data-brand-slug={resolved.slug ?? 'fallback'}
      style={{
        backgroundColor,
        color: foregroundColor,
      }}
      className="ewa-account-tile flex min-h-[144px] w-full flex-col items-center justify-center rounded-2xl p-4 text-center transition-[transform,box-shadow] duration-150 hover:-translate-y-0.5 sm:min-h-[156px]"
    >
      <ServiceIcon
        svgPath={resolved.svgPath}
        monogram={resolved.monogram}
        foregroundColor={foregroundColor}
        size="lg"
      />
      <span className="mt-3 w-full truncate text-[15px] font-semibold leading-snug">
        {account.displayName}
      </span>
      {account.accountId && (
        <span className="mt-0.5 w-full truncate text-xs font-normal leading-snug">
          {account.accountId}
        </span>
      )}
    </button>
  );
}
