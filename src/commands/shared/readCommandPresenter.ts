import {output as prettyOutput} from '@nirvana/base/utils/pretty';
import type {JsonValue} from '../../contracts/index.js';
import {buildCommandResult, renderResult} from '../../foundation/presentation/index.js';

interface ReadPresentationOptions {readonly json: boolean; readonly noColor: boolean;}

/** `renderHuman` replaces the generic human view only; JSON output is always the shared envelope. */
export function presentReadCommand<T extends JsonValue>(
    command: string, data: T, options: ReadPresentationOptions,
    renderHuman?: (data: T, options: ReadPresentationOptions) => string
): void {
    const rendered = renderHuman !== undefined && !options.json ? renderHuman(data, options)
        : renderResult(buildCommandResult(command, data), options);
    prettyOutput.write(rendered, 'basic', 0, true);
}
