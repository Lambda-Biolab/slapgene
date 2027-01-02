# Changelog

## Unreleased

### Added

- Explore circular and linear DNA maps, edit sequences and annotate features.
- Added supported SnapGene menu shortcut parity: exact modifier matching, menu
  options that show their macOS shortcut glyphs, Save All, safe Close All
  Windows, Go To, Select Range, Duplicate Feature, Paste Reverse Complement
  and Invert Selection, with unsupported reference commands left explicitly
  unavailable.
- About SlapGene now shows the Lambda Biolab and Lamb Consulting marks, links to
  the GitHub project, contributors and lambconsulting.bio, and lists copyright,
  licence and TeselaGen acknowledgement text plus contributor credits.
- Save projects as `.sdna` files with their history. Open available earlier
  versions in separate tabs.
- Import and export GenBank, EMBL, FASTA and FASTQ files.
- Open SnapGene files and review supported history entries.
- Import plain sequences and view supported AB1 and SCF traces.
- Switch between light and dark themes.

### Fixed

- Development tooling updates resolve npm audit advisories in Electron
  packaging, mutation testing and vendored Nx dependencies.
- Linux package builders reject a payload directory named for the wrong
  architecture, including Flatpak staging, before writing staging output.
- The macOS application menu About item now opens SlapGene's About dialog
  instead of Electron's default panel, and the About tab is laid out in
  compact two-column sections with shorter text and collapsed licence text.
- Closing a dirty document or the window now offers an explicit, non-default
  Don't Save action. Documents with no saved file location no longer offer an
  impossible recovery journal action.
- Use the macOS system menu bar for the command menus instead of an in-window
  menu bar.

### Known limitations

- SnapGene history is read-only. Use `.sdna` to keep changes to your project.
- Exported files may omit annotations or history. See the
  [format comparison](docs/formats/compatibility.md).
