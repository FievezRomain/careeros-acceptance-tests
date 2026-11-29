@BR-COM-019
Feature: Export owned message drafts and delivery evidence
  Scenario: A signed-in person exports retained messages for their current account and tenant
    Given an owned delivered message and a later unapproved revision
    And another owned draft plus drafts in a different account and tenant
    When the person pages through their message export
    Then each owned preview, approval and delivery receipt is returned unchanged
    And a cursor from another account or tenant is rejected
    And callers without permission cannot read the export
