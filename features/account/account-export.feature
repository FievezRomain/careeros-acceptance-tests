@BR-ACC-003
Feature: Download the account's data and career artifacts

  Scenario: An authenticated person exports their records and resume files
    Given the account contains profile facts, opportunities, resumes, applications and messages
    When the person downloads the private ZIP archive
    Then it includes owned records and the exact generated PDF and DOCX files
    And the same account in a separate tenant gets only records belonging to that tenant
    And callers without the export scope cannot download an archive
