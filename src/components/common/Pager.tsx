import { Button, Icon, ListItem, Row, Select, Text } from '@umami/react-zen';
import { useMessages } from '@/components/hooks';
import { ChevronRight } from '@/components/icons';
import { getPageSizeOption, PAGE_SIZE_OPTIONS, type PageSizeOption } from '@/lib/paging';

export interface PagerProps {
  page: string | number;
  pageSize: string | number;
  count: string | number;
  isCapped?: boolean;
  onPageChange: (nextPage: number) => void;
  onPageSizeChange?: (pageSize: PageSizeOption) => void;
  className?: string;
}

export function Pager({
  page,
  pageSize,
  count,
  isCapped,
  onPageChange,
  onPageSizeChange,
}: PagerProps) {
  const { t, labels } = useMessages();
  const maxPage = pageSize && count ? Math.ceil(+count / +pageSize) : 0;
  const lastPage = page === maxPage;
  const firstPage = page === 1;
  const showPageSize = !!onPageSizeChange && +count > Number(PAGE_SIZE_OPTIONS[0]);
  // With the picker shown, 'Page 1 of 1' confirms every row is on screen.
  const showNavigation = maxPage > 1 || isCapped || showPageSize;

  if (count === 0 || !maxPage) {
    return null;
  }

  const handlePageChange = (value: number) => {
    const nextPage = +page + +value;

    if (nextPage > 0 && nextPage <= maxPage) {
      onPageChange(nextPage);
    }
  };

  const selectedPageSize = getPageSizeOption(pageSize);
  const getPageSizeLabel = (option: PageSizeOption) => (option === 'all' ? t(labels.all) : option);

  const displayCount = isCapped ? `10,000+` : (+count).toLocaleString();

  return (
    <Row alignItems="center" justifyContent="space-between" gap="3" flexGrow={1} wrap="wrap">
      <Text color="muted">{t(labels.numberOfRecords, { x: displayCount })}</Text>
      <Row
        alignItems="center"
        justifyContent="flex-end"
        gap="3"
        wrap="nowrap"
        style={{ whiteSpace: 'nowrap' }}
      >
        {showPageSize && (
          <Select
            value={selectedPageSize}
            onChange={value => onPageSizeChange(value as PageSizeOption)}
            renderValue={() => getPageSizeLabel(selectedPageSize)}
            triggerProps={{ 'aria-label': 'Page size', style: { minWidth: 80 } }}
          >
            {PAGE_SIZE_OPTIONS.map(option => (
              <ListItem key={option} id={option}>
                {getPageSizeLabel(option)}
              </ListItem>
            ))}
          </Select>
        )}
        {showNavigation && (
          <>
            <Text color="muted">
              {t(labels.pageOf, {
                current: page.toLocaleString(),
                total: maxPage.toLocaleString(),
              })}
            </Text>
            <Row gap="1">
              <Button variant="outline" onPress={() => handlePageChange(-1)} isDisabled={firstPage}>
                <Icon size="sm" rotate={180}>
                  <ChevronRight />
                </Icon>
              </Button>
              <Button variant="outline" onPress={() => handlePageChange(1)} isDisabled={lastPage}>
                <Icon size="sm">
                  <ChevronRight />
                </Icon>
              </Button>
            </Row>
          </>
        )}
      </Row>
    </Row>
  );
}
