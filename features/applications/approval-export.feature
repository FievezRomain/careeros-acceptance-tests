@BR-APP-012
Feature: Retrieve retained application approvals
  Scenario: An owner discovers all approval receipts for an application
    Given a synthetic application with two retained package approvals
    And a second owned application without an approval
    When the person pages through their application approvals
    Then each receipt is returned unchanged and only once
    And a receipt cursor cannot be reused on the second application
    And callers in another account or tenant cannot read the receipts
