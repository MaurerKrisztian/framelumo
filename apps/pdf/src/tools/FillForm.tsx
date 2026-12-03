import { SinglePdf } from '../components/files';
import { ToolHero } from '../components/ToolLayout';
import { Editor } from '../editor/Editor';
import type { PageInfo } from '../pages';

export default function FillForm({ page }: { page: PageInfo }) {
  return (
    <SinglePdf page={page} hero={<ToolHero page={page} />}>
      {(item) => <Editor key={item.id} page={page} item={item} mode="form" />}
    </SinglePdf>
  );
}
