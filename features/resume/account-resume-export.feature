@BR-RES-011
Feature: Export the account's retained resume history
  Scenario: A signed-in person pages through their resume versions and downloads a stored file
    Given two owned resumes with multiple versions and a retained approval
    And other tenants and accounts have versions using the same resume identifier
    When the person reads their resume export
    Then the export lists every owned version once with its provenance and approval
    And the available PDF and DOCX can be downloaded using the authenticated references
    And callers without permission cannot read the export
    And a different account or tenant sees only its own records
