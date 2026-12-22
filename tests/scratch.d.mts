/** "/private/tmp" on darwin (/tmp is a symlink there); realpath(os.tmpdir()) elsewhere. */
export function scratchRoot(platform?: NodeJS.Platform): string;
